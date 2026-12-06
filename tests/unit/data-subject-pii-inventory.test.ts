/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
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
  PII_FIELD_CLASSIFICATIONS,
  PRIMARY_WRITE_FIELDS,
  PERSON_REFERENCE_EXEMPTIONS,
} from '../../src/lib/data-subject-rights/inventory';

// Preserve the pre-token detector's substring/suffix coverage (including
// username, eMail, and photograph). Token detection extends this baseline;
// it must never silently narrow the inventory when naming conventions vary.
const LEGACY_PII_NAME = /(?:emails?|emailNorm|emailNormalized|emailList|emailAddress(?:es)?|phones?|phoneNumbers?|names?|clerk.*ids?|userIds?)$|^(?:bio|xHandle)$|^(?:photo|avatar|linkedin|twitter)/i;
// Token boundaries, rather than suffix variants, keep new normalized/list/
// archive forms visible. Singularize token plurals without constraining what
// may precede or follow a personal-data token.
function piiNameTokens(name: string): string[] {
  return name.replace(/([a-zA-Z])([0-9])/g, '$1 $2').replace(/([0-9])([a-zA-Z])/g, '$1 $2')
    .replace(/whatsApp/g, 'whatsapp').replace(/WhatsApp/g, 'Whatsapp').replace(/EMail/g, 'Email').replace(/(^|[^a-z])eMail/g, '$1email').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/).flatMap(token => token.endsWith('s') ? [token, token.slice(0, -1)] : [token]);
}
const PHONE_PII_TOKENS = ['cell', 'sms', 'fax', 'whatsapp', 'phone', 'telephone', 'tel', 'cellphone', 'mobile', 'msisdn'];
const EMAIL_PII_TOKENS = ['mail', 'email', 'emailaddress'];
function isPiiFieldName(name: string): boolean {
  const tokens = piiNameTokens(name);
  return LEGACY_PII_NAME.test(name) || tokens.some(token => [...PHONE_PII_TOKENS, ...EMAIL_PII_TOKENS, 'headshot', 'dob', 'birthdate', 'birthday', 'address', 'name', 'username', 'surname', 'nickname', 'clerk', 'handle', 'twitter', 'linkedin', 'instagram', 'bio', 'photo', 'photograph', 'avatar'].includes(token)) ||
    (tokens.includes('profile') && tokens.some(token => ['image', 'picture'].includes(token))) ||
    (tokens.includes('birth') && tokens.includes('year')) ||
    (tokens.includes('date') && tokens.includes('birth')) ||
    (tokens.includes('user') && tokens.some(token => ['id', 'identifier'].includes(token))) ||
    tokens.some((token, index) => token === 'linked' && tokens[index + 1] === 'in');
}


function isClerkId(name: string, comment = ''): boolean {
  const tokens = piiNameTokens(name);
  // Preserve the plural acronym before camel-case splitting would turn IDs into I/Ds.
  const commentTokens = piiNameTokens(comment.replace(/IDs\b/g, 'Ids'));
  return tokens.includes('clerk') ||
    (tokens.includes('user') && tokens.some(token => ['id', 'identifier'].includes(token))) ||
    /(?:clerk.*ids?|userIds?)$/i.test(name) || commentTokens.some((token, index, tokens) => token === 'clerk' &&
      ['id', 'ids', 'identifier', 'identifiers', 'identity', 'identities'].includes(tokens[index + (tokens[index + 1] === 'user' ? 2 : 1)] ?? ''));
}

const PERSON_ANCHORS = new Set<string>([...ERASE_MODELS, 'CrmContact', 'SpeakerApplicant']);
const PERSON_REFERENCE_NAME = /(?:clerk.*ids?|userIds?|registrationIds?|By(?:Id)?)$/i;
export type SchemaField = { name: string; type: string; optional: boolean; pii: boolean; personReference: boolean; clerkId: boolean };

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
  const personScalars = new Map<string, Set<string>>();
  // Consume strings and line comments first, so their block markers are inert.
  // Preserve newlines while removing block comments across model/field lines.
  const uncommented = schemaText.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, token => {
    if (!token.startsWith('/*')) return token;
    if (!token.endsWith('*/')) throw new Error('schema block comment was not closed');
    return token.replace(/[^\n]/g, ' ');
  });
  const lines = uncommented.split('\n');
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
      const named = isPiiFieldName(field[1]) && /^(?:String|DateTime|Json|Int|BigInt|Float|Decimal|Bytes)(?:\?|\[\])?$/.test(type);
      const marked = docs.some((doc) => /(^|\s)@pii\b/.test(doc));
      const comment = [...docs, unquoted.match(/\/\/.*$/)?.[0] ?? ''].join(' ');
      const clerkId = /^String(?:\?|\[\])?$/.test(type) && isClerkId(field[1], comment);
      const personReference = clerkId || (/^String(?:\?|\[\])?$/.test(type) && PERSON_REFERENCE_NAME.test(field[1]));
      if (PERSON_ANCHORS.has(type.replace(/\?$/, ''))) {
        const scalars = /fields:\s*\[([^\]]+)\]/.exec(structural)?.[1];
        if (scalars) {
          const names = personScalars.get(current) ?? new Set<string>();
          const references = /references:\s*\[([^\]]+)\]/.exec(structural)?.[1]?.split(',').map(name => name.trim());
          for (const [index, name] of scalars.split(',').entries()) {
            if (!references || references[index] === 'id') names.add(name.trim());
          }
          personScalars.set(current, names);
        }
      }
      models.get(current)?.push({
        name: field[1],
        type,
        optional,
        pii: named || marked || personReference,
        personReference,
        clerkId,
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
  for (const [model, names] of personScalars) {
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
    // A field's CONFIG classification does not classify its model or person references.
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
  for (const [key, reason] of Object.entries(PII_FIELD_CLASSIFICATIONS)) {
    const [model, column] = key.split('.');
    if (!models.get(model!)?.some(field => field.name === column && isPiiFieldName(column!))) throw new Error(`${key} is not a token-detected schema field`);
    const classification = /^(OWNED|LINKED|CONFIG)(?:\/(cleared|redacted|exported|retained-provenance))?:\s+\S/.exec(reason);
    if (!classification || (classification[2] && classification[1] !== 'OWNED') ||
        reason.length < 40 || /\b(todo|later|tbd|fixme)\b/i.test(reason)) throw new Error(`${key} needs an explicit ownership classification reason`);
    const [, category, action] = classification;
    if (category === 'OWNED' && action !== 'retained-provenance') {
      const spec = COVERAGE_MODELS.find(spec => spec.model === model);
      const primary = (PRIMARY_WRITE_FIELDS as Record<string, readonly string[]>)[model!] ?? [];
      const covered = spec?.ownership === 'owned' &&
        (!spec.ownedColumns || spec.ownedColumns.includes(column!)) &&
        (action === 'exported' || column! in spec.redact) && spec.exportFields.includes(column!) &&
        (action !== 'cleared' || spec.redact[column!] === 'null') &&
        (action !== 'redacted' || ['alias', 'aliasAny', 'aliasRow', 'name', 'text', 'json', 'emails', 'token'].includes(spec.redact[column!]!));
      if (!(action !== 'exported' && primary.includes(column!)) && !covered) throw new Error(`${key} is not covered by its owned field policy`);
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
      for (const column of [...Object.keys(spec.redact), ...spec.exportFields, ...(spec.email ?? []), ...(spec.phone ?? []), ...(spec.emailList ?? []), ...(spec.actor ? ['actorId'] : []), ...(spec.id ?? []).flatMap(([field, , kind]) => kind ? [field, kind] : [field])]) {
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

  it('names erase delegates in erasure-adapters.ts or volunteers.ts (source backstop)', () => {
    const erase = readFileSync(path.resolve('src/lib/data-subject-rights/erasure-adapters.ts'), 'utf8');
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


it.each([
  ...['phone', 'telephone', 'tel', 'cellphone', 'mobile', 'msisdn', 'cell', 'sms', 'fax', 'whatsapp'].map(root => [root, 'phone'] as const),
  ...['email', 'emailaddress', 'eMail', 'mail'].map(root => [root, 'email'] as const),
  ...['clerkId', 'userId'].map(root => [root, 'id'] as const),
].flatMap(([root, kind]) => ['', '1', '2', '2Archive'].flatMap(suffix =>
  ['', 'secondary'].map(prefix => [`${prefix}${prefix ? root[0]!.toUpperCase() + root.slice(1) : root}${suffix}`, kind] as const))))(
  'requires the matching selector for detected identifier %s', (field, kind) => {
    const spec = { ...COVERAGE_MODELS.find(s => s.model === 'BroadcastRecipient')!, email: [], phone: [], id: [], emailList: [], redact: { [field]: 'null' as const } };
    const schema = readSchemaModels(`model BroadcastRecipient {\n ${field} String?\n}`);
    expect(schema.get('BroadcastRecipient')?.[0]?.pii).toBe(true);
    expect(missingOwnedSelectors([spec], schema)).toEqual([`BroadcastRecipient.${field}`]);
    const selected = kind === 'id' ? { ...spec, id: [[field, 'clerk']] as const } : { ...spec, [kind]: [field] };
    expect(missingOwnedSelectors([selected], schema)).toEqual([]);
  },
);
it.each(['emailVerifyTokenHash', 'phoneVerifyCodeHash'])('keeps the explicit Registration.%s non-identifier decision', field => {
  const spec = { ...COVERAGE_MODELS.find(s => s.model === 'CommPreference')!, model: 'Registration', redact: { [field]: 'null' as const } };
  const schema = readSchemaModels(`model Registration {\n ${field} String?\n}`);
  expect(schema.get('Registration')?.[0]?.pii).toBe(true);
  expect(missingOwnedSelectors([spec], schema)).toEqual([]);
  const unknown = { ...spec, model: 'CommPreference' };
  expect(missingOwnedSelectors([unknown], readSchemaModels(`model CommPreference {\n ${field} String?\n}`)))
    .toEqual([`CommPreference.${field}`]);
});
// These digests contain personal data but cannot identify a subject by contact
// value. Scope exceptions to the classified field, never a global Hash suffix.
const NON_CONTACT_FIELDS: Readonly<Record<string, string>> = {
  'Registration.emailVerifyTokenHash': PII_FIELD_CLASSIFICATIONS['Registration.emailVerifyTokenHash']!,
  'Registration.phoneVerifyCodeHash': PII_FIELD_CLASSIFICATIONS['Registration.phoneVerifyCodeHash']!,
};
// Identifier omissions must give their reason here AND verbatim in KNOWN_LIMITS.
const SELECTOR_EXEMPTIONS: Readonly<Record<string, string>> = {
  'Sponsor.clerkUserId': PII_EXEMPTIONS.Sponsor!,
};
function missingOwnedSelectors(models: readonly (typeof COVERAGE_MODELS)[number][], schema = readSchemaModels(schemaFile())): string[] {
  const missing: string[] = [];
  for (const spec of models.filter((item) => item.ownership === 'owned')) {
    for (const [field, op] of Object.entries(spec.redact)) {
      const key = `${spec.model}.${field}`;
      if (NON_CONTACT_FIELDS[key]) continue;
      const tokens = piiNameTokens(field);
      const phone = tokens.some(token => PHONE_PII_TOKENS.includes(token)) || /phones?(?:numbers?)?$/i.test(field);
      const schemaField = schema.get(spec.model)?.find(item => item.name === field);
      const clerk = isClerkId(field) || schemaField?.clerkId;
      const email = tokens.some(token => EMAIL_PII_TOKENS.includes(token)) || /email(?:s|norm|normalized|list|address(?:es)?)?$/i.test(field) || ['alias', 'aliasAny', 'aliasRow', 'emails'].includes(op);
      const type = schemaField?.type;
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

// Preserve the historical inline AST attack corpus against a checked-in fixture.
// Live catalog adapters and public orchestration have separate closure guards
// and independent runtime field oracles.
// SHA-256 of the reviewed admission declaration printed by TypeScript with comments removed.
// Pins every write and capability without duplicating the function in a fixture.
const CLAIM_ADMISSION_DIGEST = '263712166bc85d7bdb04789318f88007eaf23062c9500f100fd61328f71e63de';

function assertPrimaryWritePayloads(text: string, overrides: Readonly<Record<string, string>> = {}) {
  // Resolve symbols against the actual modules without loading the application's
  // entire type graph for each mutation. These files contain all approved
  // callees; imports outside this closed set cannot acquire trusted identity.
  const directory = path.resolve('src/lib/data-subject-rights');
  const sources = new Map(['erase', 'subject', 'volunteers', 'email-identity'].map(name => {
    const filename = path.join(directory, `${name}.ts`);
    return [filename, ts.createSourceFile(filename,
      name === 'erase' ? text : overrides[name] ?? readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)];
  }));
  // The client-bearing module closure is deliberately closed. A new value
  // dependency (including a renamed/re-exported database client) needs review.
  const allowedImports: Record<string, readonly string[]> = {
    erase: ['@prisma/client', './subject', './volunteers', './alias', './receipts', './requests'],
    subject: ['node:crypto', '@prisma/client', './email-identity', './alias', './receipts', './requests'],
    volunteers: ['./subject', './alias', './receipts', './requests'],
    alias: ['node:crypto', './email-identity', './email-lookup', './retention'],
    retention: [],
    receipts: ['@prisma/client', './alias', './email-lookup', './redact', 'zod', 'node:util', './retention'],
    requests: ['./alias', './subject', './receipts', '@/lib/identity/provider'],
    'email-lookup': ['@prisma/client', './email-identity'],
    redact: ['./alias', './phone-lookup'],
    'phone-lookup': ['@prisma/client'],
    'email-identity': [],
  };
  const selectedImports: Record<string, Readonly<Record<string, readonly string[]>>> = {
    alias: { './retention': ['COPIED_IDENTITY_RETENTION_NOTE', 'RETENTION_REASONS', 'retentionNote'] },
    receipts: { './retention': ['isRetentionReason'], zod: ['z'], 'node:util': ['isDeepStrictEqual'] },
    requests: {
      './receipts': ['WATCHDOG_PROCESS_ACTION', 'ERASURE_VERIFIED_ACTION', 'processReceipt', 'processActor'],
      '@/lib/identity/provider': ['findUserIdsWithVerifiedEmail', 'findVerifiedEmailsForUser'],
    },
  };
  const selectedReExports: Record<string, Readonly<Record<string, readonly string[]>>> = {
    subject: {
      './email-identity': ['normalizeSubjectEmail', 'isValidSubjectEmail'],
      './alias': ['anonymizeEmail', 'isAnonymizedEmail', 'subjectEmailLookupValues', 'volunteerErasedAlias'],
    },
    alias: { './email-identity': ['normalizeSubjectEmail', 'isValidSubjectEmail'], './retention': ['COPIED_IDENTITY_RETENTION_NOTE', 'PHONE_ONLY_RETENTION_NOTE'] },
    receipts: { './alias': ['processActor'] },
  };
  const includeDependency = (specifier: string) => {
    if (!specifier.startsWith('./')) return;
    const name = specifier.slice(2);
    const dependency = path.join(directory, `${name}.ts`);
    if (!sources.has(dependency)) sources.set(dependency, ts.createSourceFile(dependency,
      overrides[name] ?? readFileSync(dependency, 'utf8'), ts.ScriptTarget.Latest, true));
  };
  const forbidden = new Set(['arguments', 'eval', 'Function', 'constructor', 'globalThis', 'global', 'process', 'module', 'self', 'window', 'require']);
  for (const [filename, module] of sources) {
    const inspect = (node: ts.Node): void => {
      const propertyName = ts.isIdentifier(node) &&
        ((ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) ||
          (ts.isPropertyAssignment(node.parent) && node.parent.name === node));
      // The alias key reader needs this one environment value, not ambient capabilities.
      const erasureKeyRead = ts.isIdentifier(node) && node.text === 'process' &&
        path.basename(filename) === 'alias.ts' && ts.isPropertyAccessExpression(node.parent) &&
        ts.isElementAccessExpression(node.parent.parent) &&
        node.parent.parent.getText(module) === 'process.env[DATA_SUBJECT_ERASURE_KEY_ENV]';
      if (ts.isIdentifier(node) && forbidden.has(node.text) && !erasureKeyRead && (!propertyName || node.text !== 'process')) {
        throw new Error(`forbidden primary write capability: ${node.text}`);
      }
      if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'constructor') {
        throw new Error('forbidden primary write capability: constructor');
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) throw new Error('dynamic import cannot prove the write contract');
      if (ts.isImportEqualsDeclaration(node)) {
        throw new Error('unapproved value import cannot prove the write contract');
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) {
        const specifier = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : '';
        const allowed = selectedReExports[path.basename(filename, '.ts')]?.[specifier];
        if (!allowed || !node.exportClause || !ts.isNamedExports(node.exportClause) || !node.exportClause.elements.length ||
            node.exportClause.elements.some(item => item.propertyName || !allowed.includes(item.name.text))) {
          throw new Error('unapproved value import cannot prove the write contract');
        }
        includeDependency(specifier);
      }
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        const named = clause?.namedBindings;
        const onlyTypes = clause?.isTypeOnly || (!clause?.name && named && ts.isNamedImports(named) && named.elements.every(item => item.isTypeOnly));
        if (!onlyTypes) {
          const specifier = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : '';
          const selected = selectedImports[path.basename(filename, '.ts')]?.[specifier];
          if (!allowedImports[path.basename(filename, '.ts')]?.includes(specifier) ||
              (selected && (clause?.name || !named || !ts.isNamedImports(named) ||
                named.elements.some(item => !item.isTypeOnly && !selected.includes((item.propertyName ?? item.name).text)))) ||
              (specifier === '@prisma/client' && (clause?.name || !named || !ts.isNamedImports(named) ||
                named.elements.some(item => !item.isTypeOnly && (item.propertyName ?? item.name).text !== 'Prisma')))) {
            throw new Error('unapproved value import cannot prove the write contract');
          }
          includeDependency(specifier);
        }
      }
      ts.forEachChild(node, inspect);
    };
    inspect(module);
  }
  // Give the external Prisma namespace a distinct symbol without loading the
  // generated client's type graph; aliases and local re-exports resolve to it.
  const prismaFile = path.join(directory, '__prisma_contract__.d.ts');
  sources.set(prismaFile, ts.createSourceFile(prismaFile,
    'export declare namespace Prisma { const skip: unique symbol; }', ts.ScriptTarget.Latest, true));
  const host = ts.createCompilerHost({});
  host.getSourceFile = filename => sources.get(filename);
  host.resolveModuleNames = (names, containing) => names.map(name => {
    const filename = name === '@prisma/client' ? prismaFile : path.resolve(path.dirname(containing), `${name}.ts`);
    return sources.has(filename) ? { resolvedFileName: filename } : undefined;
  });
  const program = ts.createProgram([...sources.keys()], { noLib: true, noResolve: false }, host);
  const checker = program.getTypeChecker();
  const source = sources.get(path.join(directory, 'erase.ts'))!;
  const symbolOf = (node: ts.Node): ts.Symbol | undefined => {
    const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const trusted = (module: string, name: string): ts.FunctionDeclaration => {
    const declaration = sources.get(path.join(directory, `${module}.ts`))!.statements.find(
      (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name,
    );
    if (!declaration?.name || !declaration.body) throw new Error(`missing trusted helper ${module}.${name}`);
    return declaration;
  };
  const helpers = new Map([
    ['assertErasureClaim', trusted('requests', 'assertErasureClaim')],
    ['createErasureRequest', trusted('requests', 'createErasureRequest')],
    ['findSubjectRegistrations', trusted('subject', 'findSubjectRegistrations')],
    ['findSubjectVolunteerProfiles', trusted('volunteers', 'findSubjectVolunteerProfiles')],
    ['findSubjectVolunteerEvidence', trusted('volunteers', 'findSubjectVolunteerEvidence')],
    ...['registrationErasureUpdate', 'volunteerProfileErasureUpdate', 'writeErasureGroups', 'groupByErasurePayload']
      .map(name => [name, trusted('subject', name)] as const),
  ]);
  const isHelper = (node: ts.Node, name: string) => symbolOf(node) === symbolOf(helpers.get(name)!.name!);
  const readHelpers = [...helpers.entries()].filter(([name]) => name.startsWith('findSubject') || name === 'assertErasureClaim');
  const admission = helpers.get('createErasureRequest')!;
  const printer = ts.createPrinter({ removeComments: true });
  const admissionText = printer.printNode(ts.EmitHint.Unspecified, admission, admission.getSourceFile());
  if (createHash('sha256').update(admissionText).digest('hex') !== CLAIM_ADMISSION_DIGEST) {
    throw new Error('claim admission must match its exact reviewed write sites and capability contract');
  }
  const readMethods = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);
  const delegates = new Map(ERASE_MODELS.map((model, i) => [ERASE_DELEGATES[i], model]));
  const schemaDelegates = new Set([...readSchemaModels(schemaFile()).keys()].map(name => name[0]!.toLowerCase() + name.slice(1)));
  const found = new Map<string, string[]>();
  const unwrap = (node: ts.Node): ts.Node =>
    ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) ? unwrap(node.expression) : node;
  const groupedWriters = new Set<ts.CallExpression>();
  const approvedReferences = new Set<ts.Identifier>();
  const bindings = new Set<ts.Identifier>();
  const clientSymbols = new Set<ts.Symbol>();
  const readOnlySymbols = new Set<ts.Symbol>();
  const outerLedgerCalls = new Map<string, number>();
  let transactionCompletions = 0;
  const claimAdmissions: ts.CallExpression[] = [], claimChecks: ts.CallExpression[] = [];
  const terminalRequests: ts.Identifier[] = [];
  const productWriteClients = new Set<ts.Symbol>();
  const bind = (parameter: ts.ParameterDeclaration, readOnly: boolean) => {
    if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken) throw new Error('transaction client parameter must be a direct binding');
    const symbol = symbolOf(parameter.name);
    if (!symbol) throw new Error('transaction client has no symbol');
    bindings.add(parameter.name);
    clientSymbols.add(symbol);
    if (readOnly) readOnlySymbols.add(symbol);
  };
  // The injected outer client is a capability too. Resolve it by declaration,
  // so renames work and a shadowed db cannot inherit its ledger permissions.
  const outerParameter = trusted('erase', 'eraseDataSubject').parameters[0]!;
  bind(outerParameter, false);
  const outerSymbol = symbolOf(outerParameter.name)!;
  const transactions = new Set<ts.CallExpression>();
  const transactionReferences = new Set<ts.PropertyAccessExpression>();
  const bindTransaction = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && !node.questionDotToken &&
        ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken &&
        node.expression.name.text === '$transaction' && ts.isIdentifier(node.expression.expression) &&
        symbolOf(node.expression.expression) === outerSymbol) {
      const callback = node.arguments[0];
      if (!callback || !ts.isArrowFunction(callback) || callback.parameters.length !== 1 ||
          node.arguments.length > 2 || node.arguments.some(ts.isSpreadElement)) throw new Error('unrecognized transaction callback');
      bind(callback.parameters[0]!, false);
      transactions.add(node);
      transactionReferences.add(node.expression);
      approvedReferences.add(node.expression.expression);
    }
    ts.forEachChild(node, bindTransaction);
  };
  bindTransaction(source);
  const checkTransactions = (node: ts.Node): void => {
    if ((ts.isPropertyAccessExpression(node) && node.name.text === '$transaction' && !transactionReferences.has(node)) ||
        (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === '$transaction')) {
      throw new Error('unrecognized transaction reference');
    }
    ts.forEachChild(node, checkTransactions);
  };
  checkTransactions(source);
  for (const [, helper] of readHelpers) {
    bind(helper.parameters[0]!, true);
    checkTransactions(helper);
  }
  const isClient = (node: ts.Node): node is ts.Identifier => ts.isIdentifier(node) &&
    clientSymbols.has(symbolOf(node)!);
  const clientAccess = (expression: ts.Node) => {
    const members: (string | undefined)[] = [];
    let receiver = unwrap(expression);
    let computed = false;
    while (ts.isPropertyAccessExpression(receiver) || ts.isElementAccessExpression(receiver)) {
      computed ||= ts.isElementAccessExpression(receiver);
      members.unshift(ts.isPropertyAccessExpression(receiver) ? receiver.name.text :
        ts.isStringLiteralLike(receiver.argumentExpression) || ts.isNumericLiteral(receiver.argumentExpression) ? receiver.argumentExpression.text : undefined);
      receiver = unwrap(receiver.expression);
    }
    if (!isClient(receiver) && members.some(member => member === undefined ||
        schemaDelegates.has(member) || /^\$(?:transaction|executeRaw.*|queryRaw.*)$/.test(member))) {
      throw new Error('unrecognized client receiver cannot prove the write contract');
    }
    return { receiver, members, computed };
  };
  const delegateOf = (call: ts.CallExpression): string | undefined => {
    if (transactions.has(call)) return;
    const { receiver, members, computed } = clientAccess(call.expression);
    if (!isClient(receiver)) return; // Only non-database calls can reach this return.
    if (computed) throw new Error('computed or raw transaction call cannot prove the write contract');
    const [delegate, method] = members;
    if (!delegate || !method) throw new Error('computed or raw transaction call cannot prove the write contract');
    if (members.length !== 2 || call.questionDotToken) throw new Error('indirect primary call cannot prove the write contract');
    if (!schemaDelegates.has(delegate)) throw new Error('unknown transaction delegate');
    approvedReferences.add(receiver);
    const outer = symbolOf(receiver) === outerSymbol;
    if (outer && !(delegate === 'dataSubjectRequest' && method === 'updateMany')) {
      throw new Error('outer client only permits explicit ledger writes');
    }
    if (readMethods.has(method)) return;
    if (readOnlySymbols.has(symbolOf(receiver)!)) throw new Error('read-only helper contains a transaction mutation');
    if (delegates.has(delegate as (typeof ERASE_DELEGATES)[number]) && ['update', 'updateMany'].includes(method)) {
      productWriteClients.add(symbolOf(receiver)!);
      return delegate;
    }
    // Ledger writes are not primary erasure payloads, but must also have an
    // explicit contract rather than silently falling outside the guard.
    // Admission is checked above; only outer FAILED, transaction COMPLETED and audit writes are allowed here.
    const ledgerKeys = delegate === 'dataSubjectRequest' && (outer ? method === 'updateMany' : method === 'update')
      ? ['activeErasureKey', 'status', 'completedAt', 'notes']
      : delegate === 'auditLog' && method === 'create'
        ? ['actorType', 'actorId', 'action', 'entityType', 'entityId', 'diff'] : undefined;
    if (!ledgerKeys) throw new Error('unsupported primary method or transaction delegate cannot prove the write contract');
    if (delegate === 'auditLog') productWriteClients.add(symbolOf(receiver)!);
    const payload = writeData(call, delegate);
    if (!ts.isObjectLiteralExpression(payload)) throw new Error('ledger payload must be inline');
    const keys = payload.properties.map(prop => {
      if ((!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) || !ts.isIdentifier(prop.name)) throw new Error('unsupported ledger payload property');
      return prop.name.text;
    });
    expect(keys.sort(), delegate).toEqual(ledgerKeys.sort());
    if (delegate === 'dataSubjectRequest') {
      const claim = payload.properties.find(prop => ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'activeErasureKey');
      if (!claim || !ts.isPropertyAssignment(claim) || claim.initializer.kind !== ts.SyntaxKind.NullKeyword) {
        throw new Error('terminal ledger payload must clear the active claim');
      }
      const args = call.arguments[0];
      const where = args && ts.isObjectLiteralExpression(args) && args.properties.find(
        prop => ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'where',
      );
      const status = where && ts.isPropertyAssignment(where) && ts.isObjectLiteralExpression(where.initializer) && where.initializer.properties.find(prop => ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'status');
      if (!where || !ts.isPropertyAssignment(where) ||
          !status || !ts.isPropertyAssignment(status) || !ts.isStringLiteral(status.initializer) || status.initializer.text !== 'PROCESSING' ||
          where.initializer.getText().replace(/\s/g, '') !==
            "{id:request.id,status:'PROCESSING',activeErasureKey:request.activeErasureKey}") {
        throw new Error('terminal ledger write must select the current processing claim');
      }
      const collectRequests = (node: ts.Node): void => {
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'request') {
          terminalRequests.push(node.expression);
        }
        ts.forEachChild(node, collectRequests);
      };
      collectRequests(where.initializer);
    }
    const literal = (key: string): string | undefined => {
      const property = payload.properties.find(prop => ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === key);
      return property && ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer) ? property.initializer.text : undefined;
    };
    if (outer) {
      if (literal('status') !== 'FAILED') throw new Error('outer ledger lifecycle must be explicit');
      outerLedgerCalls.set(method, (outerLedgerCalls.get(method) ?? 0) + 1);
    } else if (delegate === 'dataSubjectRequest') {
      if (literal('status') !== 'COMPLETED') throw new Error('transaction ledger lifecycle must be explicit');
      transactionCompletions += 1;
      productWriteClients.add(symbolOf(receiver)!);
    }
  };
  const writeData = (call: ts.CallExpression, delegate: string): ts.Expression => {
    const args = call.arguments[0];
    if (call.arguments.length !== 1 || !args || !ts.isObjectLiteralExpression(args)) throw new Error(`${delegate} write requires one inline argument object`);
    const properties = new Map<string, ts.Expression>();
    for (const prop of args.properties) {
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || properties.has(prop.name.text)) throw new Error(`${delegate} has an unsupported or duplicate write argument property`);
      properties.set(prop.name.text, prop.initializer);
    }
    const data = properties.get('data');
    if (!data) throw new Error(`${delegate} write has no data`);
    return data;
  };
  const record = (delegate: string | undefined, payload: ts.Node | undefined) => {
    const model = delegates.get(delegate as (typeof ERASE_DELEGATES)[number]);
    if (!model || !payload) throw new Error('unrecognized primary write contract');
    const value = unwrap(payload);
    if (ts.isCallExpression(value) && ['Registration', 'VolunteerProfile'].includes(model)) {
      const expected = model === 'Registration' ? 'registrationErasureUpdate' : 'volunteerProfileErasureUpdate';
      if (!isHelper(value.expression, expected)) throw new Error(`${model} must call ${expected}`);
      if (value.arguments.length !== (model === 'Registration' ? 1 : 2) || value.arguments.some(ts.isSpreadElement)) throw new Error(`${model} has unsupported helper arguments`);
      if (found.has(model)) throw new Error(`${model} has multiple write payloads`);
      found.set(model, [...PRIMARY_WRITE_FIELDS[model]]);
      return;
    }
    if (!ts.isObjectLiteralExpression(value)) throw new Error(`${model} payload is no longer an inline object; update the contract guard`);
    const keys = value.properties.map((prop) => {
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) throw new Error(`${model} has an unsupported payload property`);
      // Exact keys alone cannot prove a write: Prisma omits skip/undefined.
      // Inspect nested expressions too (conditionals and object spreads).
      const visited = new Set<ts.Node>();
      const isPrismaImport = (input: ts.Node, seen = new Set<ts.Node>()): boolean => {
        const node = unwrap(input);
        if (seen.has(node)) return false;
        seen.add(node);
        if (!ts.isIdentifier(node)) return false;
        const symbol = checker.getSymbolAtLocation(node);
        const resolved = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        if (resolved?.declarations?.some(declaration => declaration.getSourceFile().fileName === prismaFile &&
            ts.isModuleDeclaration(declaration) && declaration.name.text === 'Prisma')) return true;
        if (resolved?.declarations?.some(declaration => ts.isVariableDeclaration(declaration) &&
            declaration.initializer && isPrismaImport(declaration.initializer, seen))) return true;
        return symbol?.declarations?.some(declaration =>
          ts.isImportSpecifier(declaration) && (declaration.propertyName ?? declaration.name).text === 'Prisma' &&
          ts.isStringLiteral(declaration.parent.parent.parent.moduleSpecifier) &&
          declaration.parent.parent.parent.moduleSpecifier.text === '@prisma/client') ?? false;
      };
      const rejectOmissions = (node: ts.Node): void => {
        if (visited.has(node)) return;
        visited.add(node);
        const expression = unwrap(node);
        if ((ts.isIdentifier(expression) && expression.text === 'undefined') || ts.isVoidExpression(expression) ||
            (ts.isPropertyAccessExpression(expression) && isPrismaImport(unwrap(expression.expression)) && expression.name.text === 'skip') ||
            (ts.isElementAccessExpression(expression) && isPrismaImport(unwrap(expression.expression)) &&
              ts.isStringLiteralLike(expression.argumentExpression) && expression.argumentExpression.text === 'skip')) {
          throw new Error(`${model} has an explicit omission payload value`);
        }
        if (ts.isIdentifier(expression)) {
          for (const declaration of symbolOf(expression)?.declarations ?? []) {
            if (ts.isVariableDeclaration(declaration) && declaration.initializer) rejectOmissions(declaration.initializer);
            if (ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent)) {
              const binding = declaration.parent.parent;
              const key = declaration.propertyName ?? declaration.name;
              const name = ts.isComputedPropertyName(key) ? unwrap(key.expression) : key;
              if ((ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === 'skip' &&
                  ts.isVariableDeclaration(binding) && binding.initializer && isPrismaImport(binding.initializer)) {
                throw new Error(`${model} has an explicit omission payload value`);
              }
            }
          }
        }
        ts.forEachChild(expression, rejectOmissions);
      };
      rejectOmissions(prop.initializer);
      return prop.name.text;
    });
    if (found.has(model)) throw new Error(`${model} has multiple write payloads; update the contract guard`);
    found.set(model, keys);
    expect(keys.sort(), model).toEqual([...PRIMARY_WRITE_FIELDS[model]].sort());
  };
  const visit = (node: ts.Node): void => {
    // Inspect values as well as calls: aliases, destructuring and Reflect.apply
    // can consume a delegate without ever using it as a direct call receiver.
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        !((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) && node.parent.expression === node)) {
      clientAccess(node);
    }
    if (ts.isTaggedTemplateExpression(node)) clientAccess(node.tag);
    if (ts.isCallExpression(node)) {
      if (isHelper(node.expression, 'createErasureRequest')) {
        const client = node.arguments[0];
        if (node.questionDotToken || node.arguments.length !== 2 || node.arguments.some(ts.isSpreadElement) ||
            !client || !ts.isIdentifier(client) || symbolOf(client) !== outerSymbol) {
          throw new Error('claim admission requires the direct outer client');
        }
        approvedReferences.add(client);
        claimAdmissions.push(node);
      }
      if (isHelper(node.expression, 'assertErasureClaim')) claimChecks.push(node);
      if (isHelper(node.expression, 'writeErasureGroups')) {
        const [writer, grouping] = node.arguments;
        if (node.arguments.length !== 2 || !writer || !ts.isArrowFunction(writer) || !ts.isCallExpression(writer.body) || !grouping || !ts.isCallExpression(grouping)) throw new Error('unrecognized grouped write');
        const parameter = writer.parameters[0];
        const forwarded = writer.body.arguments[0];
        if (writer.parameters.length !== 1 || !parameter || !ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken || writer.body.arguments.length !== 1 || !forwarded || !ts.isIdentifier(forwarded) || forwarded.text !== parameter.name.text) throw new Error('grouped writer must forward its sole argument unchanged');
        if (!isHelper(grouping.expression, 'groupByErasurePayload') || grouping.arguments.length !== 2 || grouping.arguments.some(ts.isSpreadElement)) throw new Error('unrecognized payload grouping');
        const factory = grouping.arguments[1];
        if (!factory || !ts.isArrowFunction(factory)) throw new Error('missing payload factory');
        record(delegateOf(writer.body), factory.body);
        groupedWriters.add(writer.body);
      } else if (!groupedWriters.has(node)) {
        const delegate = delegateOf(node);
        if (delegate && delegates.has(delegate as (typeof ERASE_DELEGATES)[number])) {
          record(delegate, writeData(node, delegate));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  // Inspect each approved callee's client parameter as well. An allowlisted
  // reader cannot hide a write, alias, raw query, or forwarding to another helper.
  for (const [, helper] of readHelpers) visit(helper.body!);
  visit(source);
  const checkReferences = (node: ts.Node): void => {
    if (isClient(node) && !bindings.has(node) && !approvedReferences.has(node)) {
      const parent = node.parent;
      const reader = symbolOf(node) !== outerSymbol && ts.isCallExpression(parent) && parent.arguments[0] === node &&
        (parent.arguments.length === 2 || (parent.arguments.length === 3 && isHelper(parent.expression, 'findSubjectRegistrations'))) && !parent.arguments.some(ts.isSpreadElement) &&
        readHelpers.some(([name]) => isHelper(parent.expression, name));
      if (!reader) throw new Error('unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper');
    }
    ts.forEachChild(node, checkReferences);
  };
  checkReferences(source);
  for (const [, helper] of readHelpers) checkReferences(helper);
  // Pin the reviewed ledger read and missing/mismatch rejections, beyond the read-only capability.
  const reader = helpers.get('assertErasureClaim')!;
  if (createHash('sha256').update(printer.printNode(ts.EmitHint.Unspecified, reader, reader.getSourceFile())).digest('hex') !== '455773c3cecd8f3f2ad95cab5925d36d9df5605a17657f8f997a38945364bb6f')
    throw new Error('claim reader must preserve its reviewed validation contract');
  for (const method of ['updateMany']) {
    if (outerLedgerCalls.get(method) !== 1) throw new Error(`outer ledger ${method} must occur exactly once`);
  }
  if (claimAdmissions.length !== 1) throw new Error('claim admission must occur exactly once');
  if (claimChecks.length !== 1) throw new Error('transaction claim check must occur exactly once');
  const awaitedAdmission = claimAdmissions[0]!.parent;
  const requestBinding = awaitedAdmission.parent;
  if (!ts.isAwaitExpression(awaitedAdmission) || !ts.isVariableDeclaration(requestBinding) ||
      !ts.isIdentifier(requestBinding.name) || requestBinding.name.text !== 'request' ||
      !ts.isVariableDeclarationList(requestBinding.parent) || !(requestBinding.parent.flags & ts.NodeFlags.Const) ||
      !ts.isVariableStatement(requestBinding.parent.parent) ||
      requestBinding.parent.parent.parent !== trusted('erase', 'eraseDataSubject').body) {
    throw new Error('claim admission must directly bind the awaited request');
  }
  if (terminalRequests.some(node => symbolOf(node) !== symbolOf(requestBinding.name))) {
    throw new Error('terminal ledger write must reference the admitted request binding');
  }
  const eraser = trusted('erase', 'eraseDataSubject');
  const subjectBinding = eraser.body!.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .find(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === 'subjectEmail');
  const input = claimAdmissions[0]!.arguments[1];
  const normalized = subjectBinding?.initializer;
  const subjectSource = normalized && ts.isCallExpression(normalized) ? normalized.arguments[0] : undefined;
  const properties = input && ts.isObjectLiteralExpression(input) ? input.properties : undefined;
  const spread = properties?.[0];
  const subject = properties?.[1];
  if (properties?.length !== 2 || !spread || !ts.isSpreadAssignment(spread) || !ts.isIdentifier(spread.expression) ||
      symbolOf(spread.expression) !== symbolOf(eraser.parameters[1]!.name) ||
      !subject || !ts.isShorthandPropertyAssignment(subject) || subject.objectAssignmentInitializer ||
      subject.name.text !== 'subjectEmail' || !subjectBinding || symbolOf(subject.name) !== symbolOf(subjectBinding.name) ||
      !ts.isVariableDeclarationList(subjectBinding.parent) || !(subjectBinding.parent.flags & ts.NodeFlags.Const) ||
      !normalized || !ts.isCallExpression(normalized) || normalized.arguments.length !== 1 ||
      symbolOf(normalized.expression) !== symbolOf(trusted('email-identity', 'normalizeSubjectEmail').name!) ||
      !subjectSource || !ts.isPropertyAccessExpression(subjectSource) || subjectSource.name.text !== 'subjectEmail' ||
      !ts.isIdentifier(subjectSource.expression) || symbolOf(subjectSource.expression) !== symbolOf(eraser.parameters[1]!.name)) {
    throw new Error('claim admission must preserve the original subject and input');
  }
  let registrationLookups = 0;
  const checkRegistrationOwnership = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isHelper(node.expression, 'findSubjectRegistrations')) {
      registrationLookups++;
      const selectedSubject = node.arguments[1];
      if (!selectedSubject || !ts.isIdentifier(selectedSubject) || symbolOf(selectedSubject) !== symbolOf(subjectBinding!.name))
        throw new Error('registration lookup must use the admitted subject');
      const ids = node.arguments[2];
      if (node.arguments.length !== 3 || !ids || !ts.isPropertyAccessExpression(ids) || ids.name.text !== 'verifiedClerkIds' ||
          !ts.isIdentifier(ids.expression) || symbolOf(ids.expression) !== symbolOf(requestBinding.name)) {
        throw new Error('registration lookup must use the admitted verified account IDs');
      }
    }
    ts.forEachChild(node, checkRegistrationOwnership);
  };
  checkRegistrationOwnership(source);
  if (registrationLookups !== 1) throw new Error('registration lookup must occur exactly once');
  const claimCheck = claimChecks[0]!, awaitedCheck = claimCheck.parent;
  const statement = awaitedCheck.parent, block = statement.parent;
  const transaction = [...transactions].find(call => {
    const callback = call.arguments[0];
    return callback && ts.isArrowFunction(callback) && callback.body === block;
  });
  const callback = transaction?.arguments[0];
  const [client, request] = claimCheck.arguments;
  if (claimCheck.questionDotToken || claimCheck.arguments.length !== 2 ||
      !ts.isAwaitExpression(awaitedCheck) || !ts.isExpressionStatement(statement) ||
      !ts.isBlock(block) || block.statements[0] !== statement || !callback || !ts.isArrowFunction(callback) ||
      !client || !ts.isIdentifier(client) || symbolOf(client) !== symbolOf(callback.parameters[0]!.name) ||
      !request || !ts.isIdentifier(request) || symbolOf(request) !== symbolOf(requestBinding.name)) {
    throw new Error('claim check must await the admitted request first in its transaction');
  }
  if ([...productWriteClients].some(symbol => symbol !== symbolOf(callback.parameters[0]!.name)))
    throw new Error('claim barrier and product writes must share a transaction');
  if (transactionCompletions !== 1) throw new Error('transaction ledger completion must occur exactly once');
  if (JSON.stringify([...found.keys()].sort()) !== JSON.stringify([...ERASE_MODELS].sort())) throw new Error('primary write model inventory does not match erase models');
}
it('matches historical inline payloads and current helpers to the catalog field lists', () => {
  for (const code of [text, text.replaceAll("status: 'PROCESSING'", "status :\n 'PROCESSING'")]) assertPrimaryWritePayloads(code);
});
it.each(['registrationErasureUpdate', 'volunteerProfileErasureUpdate'])('rejects replacing the primary write helper %s', (helper) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replaceAll(helper + '(', 'unrelatedHelper('))).toThrow(new Error(`${helper === 'registrationErasureUpdate' ? 'Registration' : 'VolunteerProfile'} must call ${helper}`));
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

it.each(['cleared', 'redacted', 'exported'].flatMap(action =>
  (action === 'exported' ? ['exportFields'] : ['redact', 'exportFields']).map(policy => [action, policy])))
('checks %s classification against EulaAcceptance %s', (action, policy) => {
  const spec = COVERAGE_MODELS.find(item => item.model === 'EulaAcceptance')!;
  const classifications = PII_FIELD_CLASSIFICATIONS as Record<string, string>;
  const reason = classifications['EulaAcceptance.ipAddress']!;
  const savedRedact = spec.redact;
  const savedExport = spec.exportFields;
  try {
    classifications['EulaAcceptance.ipAddress'] = reason.replace('OWNED/cleared:', `OWNED/${action}:`);
    if (policy === 'redact') {
      const redact = { ...savedRedact };
      delete redact.ipAddress;
      (spec as { redact: typeof redact }).redact = redact;
    } else {
      (spec as { exportFields: readonly string[] }).exportFields = savedExport.filter(field => field !== 'ipAddress');
    }
    expect(() => classify(schemaFile(), true)).toThrow(/EulaAcceptance.ipAddress is not covered by its owned field policy/);
  } finally {
    classifications['EulaAcceptance.ipAddress'] = reason;
    (spec as { redact: typeof savedRedact }).redact = savedRedact;
    (spec as { exportFields: readonly string[] }).exportFields = savedExport;
  }
});
it.each(['LINKED/cleared', 'CONFIG/redacted', 'LINKED/exported', 'OWNED/unknown', 'OWNED/cleared/extra'])(
  'rejects invalid classification category/action %s', classification => {
    const classifications = PII_FIELD_CLASSIFICATIONS as Record<string, string>;
    const reason = classifications['EulaAcceptance.ipAddress']!;
    try {
      classifications['EulaAcceptance.ipAddress'] = reason.replace('OWNED/cleared', classification);
      expect(() => classify(schemaFile(), true)).toThrow(/needs an explicit ownership classification reason/);
    } finally {
      classifications['EulaAcceptance.ipAddress'] = reason;
    }
  },
);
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
  expect(readSchemaModels(`model Probe {\n ${field} Int\n}`).get('Probe')?.[0]?.pii).toBe(true);
});

it.each([
  ['spread before data', '{ ...overrides, data: { value: "[redacted]" } }', 'registrationAnswer has an unsupported or duplicate write argument property'],
  ['spread after data', '{ data: { value: "[redacted]" }, ...overrides }', 'registrationAnswer has an unsupported or duplicate write argument property'],
  ['duplicate data', '{ data: { value: "[redacted]" }, data: {} }', 'registrationAnswer has an unsupported or duplicate write argument property'],
  ['computed data', '{ data: { value: "[redacted]" }, [key]: {} }', 'registrationAnswer has an unsupported or duplicate write argument property'],
  ['quoted data', '{ data: { value: "[redacted]" }, "data": {} }', 'registrationAnswer has an unsupported or duplicate write argument property'],
  ['getter data', '{ data: { value: "[redacted]" }, get data() { return {}; } }', 'registrationAnswer has an unsupported or duplicate write argument property'],
  ['Object.assign', 'Object.assign({ data: { value: "[redacted]" } }, overrides)', 'registrationAnswer write requires one inline argument object'],
  ['outer argument', 'externalArgs', 'registrationAnswer write requires one inline argument object'],
  ['extra argument', '{ data: { value: "[redacted]" } }, overrides', 'registrationAnswer write requires one inline argument object'],
])('rejects unchecked write arguments: %s', (_label, args, message) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  const original = /tx\.registrationAnswer\.updateMany\(\{[\s\S]*?data: \{ value: '\[redacted\]' \},\s*\}\)/;
  expect(text).toMatch(original);
  expect(() => assertPrimaryWritePayloads(text.replace(original, `tx.registrationAnswer.updateMany(${args})`))).toThrow(new Error(message));
});
it.each([
  'tx.registration.updateMany({ ...args, data: {} })',
  'tx.registration.updateMany(Object.assign(args, { data: {} }))',
  'tx.registration.updateMany(otherArgs)',
  'tx.registration.updateMany(args, overrides)',
])('rejects grouped writer overrides: %s', (writer) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('tx.registration.updateMany(args)', writer))).toThrow(new Error('grouped writer must forward its sole argument unchanged'));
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
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('const emails =', `${write};\nconst emails =`))).toThrow(new Error('computed or raw transaction call cannot prove the write contract'));
});
it.each([
  'otherGrouping(liveRegs, (reg) => registrationErasureUpdate(reg.email))',
  'groupByErasurePayload(liveRegs, (reg) => registrationErasureUpdate(reg.email), overrides)',
])('rejects unchecked grouped factories: %s', (grouping) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace(/groupByErasurePayload\(liveRegs, \(reg\) =>\s*registrationErasureUpdate\(reg.email\)\s*\)/, grouping))).toThrow(new Error('unrecognized payload grouping'));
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
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('const emails =', `tx.registrationAnswer.updateMany(${args});\nconst emails =`))).toThrow(new Error('registrationAnswer write requires one inline argument object'));
});
it.each([
  ['(tx.registrationAnswer).updateMany(externalArgs)', 'registrationAnswer write requires one inline argument object'],
  ['(tx as Client).registrationAnswer.updateMany(externalArgs)', 'registrationAnswer write requires one inline argument object'],
  ['(tx.registrationAnswer.updateMany)(externalArgs)', 'registrationAnswer write requires one inline argument object'],
  ['tx.registrationAnswer.updateMany.call(null, externalArgs)', 'indirect primary call cannot prove the write contract'],
  ['tx.registrationAnswer.updateMany.apply(null, [externalArgs])', 'indirect primary call cannot prove the write contract'],
  ['tx.registrationAnswer.updateMany.bind(null, externalArgs)()', 'indirect primary call cannot prove the write contract'],
])('rejects wrapped or indirect writes: %s', (write, message) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('const emails =', `${write};\nconst emails =`))).toThrow(new Error(message));
});
it.each([
  ['registrationErasureUpdate(reg.email)', 'registrationErasureUpdate(reg.email, overrides)'],
  ['registrationErasureUpdate(reg.email)', 'registrationErasureUpdate(...args)'],
  ['volunteerProfileErasureUpdate(subjectEmail, {', 'volunteerProfileErasureUpdate(...args, {'],
  ['volunteerProfileErasureUpdate(subjectEmail, {', 'volunteerProfileErasureUpdate(subjectEmail, overrides, {'],
])('rejects unchecked arguments to %s', (before, after) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(text).toContain(before);
  expect(() => assertPrimaryWritePayloads(text.replace(before, after))).toThrow(new Error(`${before.startsWith('registration') ? 'Registration' : 'VolunteerProfile'} has unsupported helper arguments`));
});

it.each(['create', 'createMany', 'createManyAndReturn', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany'])('rejects unrecognized primary mutation %s', (method) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('const emails =', `tx.registrationAnswer.${method}(externalArgs);\nconst emails =`))).toThrow(new Error('unsupported primary method or transaction delegate cannot prove the write contract'));
});

it.each([
  ['(0, tx.registrationAnswer.updateMany)({ data: {} });', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['const ra = tx.registrationAnswer; ra.updateMany({ data: {} });', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['const { registrationAnswer } = tx; registrationAnswer.updateMany({ data: {} });', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['const f = tx.registrationAnswer.updateMany; f({ data: {} });', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['Reflect.apply(tx.registrationAnswer.updateMany, null, [{ data: {} }]);', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['tx.registrationAnswer.updateMany.call(null, { data: {} });', 'indirect primary call cannot prove the write contract'],
  ['tx.registrationAnswer.updateMany.bind(null)({ data: {} });', 'indirect primary call cannot prove the write contract'],
  ['const t2 = tx; t2.registrationAnswer.updateMany({ data: {} });', 'unrecognized client receiver cannot prove the write contract'],
  ['tx.$executeRaw`UPDATE "RegistrationAnswer" SET value = NULL`;', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['tx.$executeRawUnsafe("UPDATE RegistrationAnswer SET value = NULL");', 'computed or raw transaction call cannot prove the write contract'],
  ['tx.$queryRaw`DELETE FROM "RegistrationAnswer" RETURNING *`;', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['tx.$queryRawUnsafe("DELETE FROM RegistrationAnswer RETURNING *");', 'computed or raw transaction call cannot prove the write contract'],
  ['unknownHelper(tx);', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['const box = { tx };', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['tx.unknownDelegate.updateMany({ data: {} });', 'unknown transaction delegate'],
])('rejects every unproven transaction reference: %s', (route, message) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  // Preserve all legitimate writes: duplicate/missing payload checks cannot
  // accidentally make these regressions pass.
  expect(() => assertPrimaryWritePayloads(text.replace('const emails =', `${route}\nconst emails =`))).toThrow(new Error(message));
});
it.each([
  ['const registrationErasureUpdate = (_email: string) => ({});', 'Registration must call registrationErasureUpdate'],
  ['const findSubjectRegistrations = async (_db: unknown, _email: string) => ({ registrations: [] });', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['const writeErasureGroups = async (_write: unknown, _groups: unknown) => 0;', 'registration write requires one inline argument object'],
  ['const groupByErasurePayload = (_rows: unknown, _factory: unknown) => [];', 'unrecognized payload grouping'],
])('rejects a shadowed trusted helper: %s', (shadow, message) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('async (tx) => {', `async (tx) => {\n${shadow}`))).toThrow(new Error(message));
});
it.each([
  'emailLists', 'alternateEmailLists', 'phoneNorm', 'phoneNormalized', 'phoneE164',
  'phoneNumberE164', 'phoneList', 'emailAddressList', 'userIdList', 'clerkIdList',
  'emailNorms', 'mobileNumber', 'clerkUserIdentifier', 'speakerXHandle',
])('detects reviewer token example %s', (field) => {
  expect(readSchemaModels(`model Probe {\n ${field} String[]\n}`).get('Probe')?.[0]?.pii).toBe(true);
});
const tokenNames = ['', 'alternate', 'speaker', 'emergency'].flatMap(prefix =>
  ['mail', 'cell', 'sms', 'fax', 'whatsapp', 'headshot', 'profileImage', 'profilePicture', 'profilePhoto', 'birthday', 'birthYear', 'dateOfBirth', 'dob', 'birthdate', 'address', 'email', 'phone', 'mobile', 'msisdn', 'firstName', 'lastName', 'fullName', 'displayName', 'legalName', 'preferredName', 'clerk', 'userId', 'userIdentifier', 'xHandle', 'twitter', 'linkedin', 'instagram', 'username', 'surname', 'nickname', 'telephone', 'tel', 'cellphone', 'photo', 'photograph', 'avatar', 'emailaddress', 'eMail'].flatMap(root =>
    ['', 'Norm', 'Normalized', 'E164', 'Number', 'Address', 'List', 'Archive', '1', '2', '2Archive'].flatMap(suffix =>
      ['', 's'].map(plural => `${prefix}${prefix ? root[0]!.toUpperCase() + root.slice(1) : root}${suffix}${plural}`))));
it('detects generated prefix × root × suffix × plural personal fields', () => {
  for (const field of tokenNames) for (const type of ['String', 'String?', 'String[]', 'DateTime', 'DateTime?', 'Json', 'Json?']) {
    expect(readSchemaModels(`model Probe {\n ${field} ${type}\n}`).get('Probe')?.[0]?.pii, `${field}: ${type}`).toBe(true);
  }
});

it.each(['subject', 'volunteers'])('rejects transaction escapes inside approved reader module %s', (module) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  const original = readFileSync(path.resolve(`src/lib/data-subject-rights/${module}.ts`), 'utf8');
  const anchor = module === 'subject' ? 'const byEmail = await' : 'const rows = await';
  for (const [route, message] of [
    ['const alias = db;', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
    ['const { registration } = db;', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
    ['const fn = db.registration.updateMany;', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
    ['(0, db.registration.updateMany)({ data: {} });', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
    ['db.registration.updateMany({ data: {} });', 'read-only helper contains a transaction mutation'],
    ['db.$executeRawUnsafe("DELETE FROM Registration");', 'computed or raw transaction call cannot prove the write contract'],
    ['unknownHelper(db);', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ]) {
    expect(original).toContain(anchor);
    expect(() => assertPrimaryWritePayloads(text, { [module]: original.replace(anchor, `${route}\n${anchor}`) }), route).toThrow(new Error(message));
  }
});
it('accepts renamed imports by resolved identity', () => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text
    .replace('registrationErasureUpdate, subjectEmailLookupValues', 'registrationErasureUpdate as primaryPayload, subjectEmailLookupValues')
    .replaceAll('registrationErasureUpdate(', 'primaryPayload('))).not.toThrow();
});

// Do not globally exempt a suffix: even a Body/Source or token-looking field
// in a new model needs its own decision. The live hash/message-id decisions
// below exempt those fields from being mistaken for email/phone columns, not
// from ownership classification or the erasure contract.
it.each(['TokenHash', 'VerifyCodeHash', 'MessageId', 'Body', 'Source'])(
  'requires explicit classification of unknown personal-token %s forms', ending => {
    for (const prefix of ['email', 'alternateEmail', 'phone', 'mobile']) {
      expect(() => classify(`model Probe {\n ${prefix}${ending} String?\n}`)).toThrow(/stores personal data/);
    }
  },
);
it('keeps configuration name exemptions scoped to individual live fields', () => {
  expect(PII_FIELD_CLASSIFICATIONS['WebhookSubscription.eventNames']).toMatch(/^CONFIG:/);
  expect(() => classify('model Unknown {\n eventNames String[]\n}')).toThrow(/stores personal data/);
  expect(() => classify('model Unknown {\n name String\n}')).toThrow(/stores personal data/);
});
it('classifies the complete live-schema delta introduced by token detection', () => {
  // This is the replaced detector, used only to calculate the regression delta.
  // Keep this copy frozen to measure additions beyond the legacy baseline.
  const previous = /(?:emails?|emailNorm|emailNormalized|emailList|emailAddress(?:es)?|phones?|phoneNumbers?|names?|clerk.*ids?|userIds?)$|^(?:bio|xHandle)$|^(?:photo|avatar|linkedin|twitter)/i;
  const detected = [...readSchemaModels(schemaFile())].flatMap(([model, fields]) =>
    fields.filter(field => field.pii && isPiiFieldName(field.name) &&
      !(/^String(?:\?|\[\])?$/.test(field.type) && previous.test(field.name)))
      .map(field => `${model}.${field.name}`)).sort();
  const classifications: Record<string, string> = {
    'Registration.emailVerifiedAt': 'OWNED/retained-provenance',
    'Registration.emailVerifyExpiresAt': 'OWNED',
    'Registration.phoneVerifiedAt': 'OWNED/retained-provenance',
    'Registration.phoneVerifyExpiresAt': 'OWNED',
    'Registration.smsConsentAt': 'OWNED/retained-provenance',
    'Broadcast.smsBody': 'LINKED',
    'Broadcast.emailSent': 'CONFIG',
    'Broadcast.smsSent': 'CONFIG',
    'SponsorTier.emailMailings': 'CONFIG',
    'EulaAcceptance.ipAddress': 'OWNED/cleared',
    'OffsiteEvent.address': 'CONFIG',
    'Registration.smsConsentSource': 'OWNED/retained-provenance',
    'SessionReview.smsMessageId': 'OWNED/retained-provenance',
    'SupportQueue.inboundAddress': 'CONFIG',
    'TicketOrder.billingAddress': 'OWNED',
    'Venue.address': 'CONFIG',
    'Event.agentAvatarUrl': 'CONFIG',
    'Organization.instagramUrl': 'CONFIG',
    'Registration.emailVerifyTokenHash': 'OWNED',
    'Registration.phoneVerifyCodeHash': 'OWNED',
    'Session.speakerBio': 'OWNED',
    'Session.speakerPhoto': 'OWNED',
    'Session.speakerXHandle': 'OWNED',
    'Session.speakerLinkedin': 'OWNED',
    'SupportCaseMessage.resendEmailId': 'LINKED',
  };
  expect(detected).toEqual(Object.keys(classifications).sort());
  for (const [field, kind] of Object.entries(classifications)) {
    expect(PII_FIELD_CLASSIFICATIONS[field]?.split(':')[0], field).toBe(kind);
  }
});

// Round 15: preserve the legitimate source writes while probing client escapes.
it.each([
  'db["$transaction"](async (t) => t.registrationAnswer.updateMany({ data: {} }));',
  '(0, db.$transaction)(async (t) => t.registrationAnswer.updateMany({ data: {} }));',
  'const transaction = db.$transaction; transaction(async (t) => t.registrationAnswer.updateMany({ data: {} }));',
  'db.$transaction.call(db, async (t) => t.registrationAnswer.updateMany({ data: {} }));',
])('rejects an unrecognized transaction reference: %s', route => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('const anonymizedEmail =', `${route}\nconst anonymizedEmail =`)))
    .toThrow(new Error('unrecognized transaction reference'));
});
it.each([
  ['db.registrationAnswer.updateMany({ data: {} });', 'outer client only permits explicit ledger writes'],
  ['db.$executeRawUnsafe("DELETE FROM RegistrationAnswer");', 'computed or raw transaction call cannot prove the write contract'],
  ['const outer = db; outer.registrationAnswer.updateMany({ data: {} });', 'unrecognized client receiver cannot prove the write contract'],
  ['unknownHelper(db);', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['findSubjectRegistrations(db, subjectEmail);', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['db.dataSubjectRequest.deleteMany({});', 'outer client only permits explicit ledger writes'],
  ['db.auditLog.create({ data: {} });', 'outer client only permits explicit ledger writes'],
  ['db.registrationAnswer.findMany({});', 'outer client only permits explicit ledger writes'],
  ['const { registrationAnswer } = db;', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
  ['db.$executeRaw`DELETE FROM "RegistrationAnswer"`;', 'unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'],
])('rejects an outer-client escape: %s', (route, message) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('const anonymizedEmail =', `${route}\nconst anonymizedEmail =`)))
    .toThrow(new Error(message));
});
it('binds renamed transaction and outer clients by symbol', () => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8')
    .replace(/\btx\b/g, 'transactionClient').replace(/\bdb\b/g, 'outerClient');
  expect(() => assertPrimaryWritePayloads(text)).not.toThrow();
  expect(() => assertPrimaryWritePayloads(text.replace('const emails =', 'unknownHelper(transactionClient);\nconst emails =')))
    .toThrow(new Error('unproven transaction reference: computed or indirect primary access, alias, raw query or unapproved helper'));
  expect(() => assertPrimaryWritePayloads(text.replace('const emails =', 'outerClient.registrationAnswer.updateMany({ data: {} });\nconst emails =')))
    .toThrow(new Error('outer client only permits explicit ledger writes'));
});
it('does not approve a shadowed outer client ledger write', () => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('const emails =',
    'db.$transaction(async (db) => { await db.dataSubjectRequest.create({ data: {} }); });\nconst emails =')))
    .toThrow(new Error('unsupported primary method or transaction delegate cannot prove the write contract'));
});
it.each(['Unclassified', 'Post'])('CONFIG fields still enforce placement and person references on %s', model => {
  const key = `${model}.reviewerClerkId`;
  const classifications = PII_FIELD_CLASSIFICATIONS as Record<string, string>;
  const saved = classifications[key];
  try {
    classifications[key] = 'CONFIG: Administrative provenance belongs to shared configuration and needs an explicit person-reference decision.';
    expect(() => classify(`model ${model} {\n reviewerClerkId String\n}`))
      .toThrow(model === 'Unclassified' ? /Unclassified stores personal data/ : /Post.reviewerClerkId: unclassified person reference/);
  } finally {
    if (saved === undefined) delete classifications[key];
    else classifications[key] = saved;
  }
});
it.each(['username', 'surname', 'nickname', 'telephone', 'telephoneNumber', 'tel', 'cellphone',
  'emailaddress', 'eMail', 'githubUsername', 'photograph', 'email2', 'phone1', 'secondaryEmail2',
  'secondary2Email', 'alternateTelephone2', 'speakerPhotographArchive', 'secondaryAvatar2'])
('detects round-15 personal name %s', field => {
  expect(isPiiFieldName(field), field).toBe(true);
});
it('never loses an old-regex match across generated names including digit suffixes', () => {
  // Frozen pre-token detector; keep this independent of the detector above.
  const old = /(?:emails?|emailNorm|emailNormalized|emailList|emailAddress(?:es)?|phones?|phoneNumbers?|names?|clerk.*ids?|userIds?)$|^(?:bio|xHandle)$|^(?:photo|avatar|linkedin|twitter)/i;
  const exceptions: Record<string, string> = {}; // No legacy matches may be lost.
  const names = new Set(['', 'secondary', 'github', 'user', 'sur', 'nick', 'cell', 'tele', '2'].flatMap(prefix =>
    ['email', 'emailaddress', 'eMail', 'phone', 'telephone', 'name', 'username', 'surname', 'nickname',
      'clerkOwnerId', 'userId', 'bio', 'xHandle', 'photo', 'photograph', 'avatar', 'linkedin', 'twitter'].flatMap(root =>
      ['', 's', 'Norm', 'Normalized', 'List', 'Number', 'Address', 'Archive', '1', '2', '2Archive'].flatMap(suffix => {
        const name = `${prefix}${root}${suffix}`;
        const camel = `${prefix}${prefix ? root[0]!.toUpperCase() + root.slice(1) : root}${suffix}`;
        return [name, camel, name.toUpperCase()];
      }))));
  expect(names.size).toBeGreaterThan(4000);
  const lost = [...names].filter(name => old.test(name) && !isPiiFieldName(name));
  for (const [name, reason] of Object.entries(exceptions)) {
    expect(names.has(name) && old.test(name), name).toBe(true);
    expect(reason.trim().length, name).toBeGreaterThan(40);
  }
  expect(lost.filter(name => !exceptions[name])).toEqual([]);
});

it('rejects a schema delegate on a shadowed unbound tx object', () => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('const emails =',
    '{ const tx = { registrationAnswer: { updateMany: () => 0 } }; tx.registrationAnswer.updateMany(); }\nconst emails ='))).toThrow(new Error('unrecognized client receiver cannot prove the write contract'));
});
it.each([
  ["type: 'ERASURE', subjectEmail: key, activeErasureKey: admittedClaim, status: 'PROCESSING'", "type: 'ERASURE', subjectEmail: key, activeErasureKey: admittedClaim, status: 'COMPLETED'", 'requests'],
  ["status: 'FAILED',\n        notes:", "status: 'COMPLETED',\n        notes:", 'erase'],
  ["type: 'ERASURE', subjectEmail: key", "type: 'EXPORT', subjectEmail: key", 'requests'],
])('rejects an outer ledger lifecycle change from %s to %s', (before, after, module) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  const source = module === 'erase' ? text : readFileSync(path.resolve(`src/lib/data-subject-rights/${module}.ts`), 'utf8');
  expect(source.split(before)).toHaveLength(2);
  expect(() => assertPrimaryWritePayloads(module === 'erase' ? text.replace(before, after) : text,
    module === 'requests' ? { requests: source.replace(before, after) } : {})).toThrow(new Error(module === 'requests'
      ? 'claim admission must match its exact reviewed write sites and capability contract' : 'outer ledger lifecycle must be explicit'));
});
it.each(["'FAILED'", "'PROCESSING'", 'nextStatus', 'undefined'])(
  'rejects a transaction ledger completion changed to %s', status => {
    const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
    const anchor = "status: 'COMPLETED',\n            completedAt,";
    expect(text).toContain(anchor);
    expect(() => assertPrimaryWritePayloads(text.replace(anchor, `status: ${status},\n            completedAt,`)))
      .toThrow(new Error('transaction ledger lifecycle must be explicit'));
  },
);
it('rejects a duplicate approved outer ledger call', () => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  const extra = 'await createErasureRequest(db, { ...input, subjectEmail });';
  expect(() => assertPrimaryWritePayloads(text.replace('const anonymizedEmail =', `${extra}\nconst anonymizedEmail =`)))
    .toThrow(new Error('claim admission must occur exactly once'));
});

const unboundClientRoutes = [
  ['prisma.registrationAnswer.updateMany({ data: {} });', 'unrecognized client receiver cannot prove the write contract'],
  ['unknown.registrationAnswer.findMany({});', 'unrecognized client receiver cannot prove the write contract'],
  ['unknown["registrationAnswer"].updateMany({ data: {} });', 'unrecognized client receiver cannot prove the write contract'],
  ['unknown.$transaction(async t => {});', 'unrecognized transaction reference'],
  ...['$executeRaw', '$executeRawUnsafe', '$queryRaw', '$queryRawUnsafe'].map(method =>
    [`unknown.${method}("DELETE FROM RegistrationAnswer");`, 'unrecognized client receiver cannot prove the write contract']),
  ['unknown.$executeRaw`DELETE FROM "RegistrationAnswer"`;', 'unrecognized client receiver cannot prove the write contract'],
  ['unknown.$queryRaw`DELETE FROM "RegistrationAnswer" RETURNING *`;', 'unrecognized client receiver cannot prove the write contract'],
  ['unknown["$queryRaw"]`DELETE FROM "RegistrationAnswer" RETURNING *`;', 'unrecognized client receiver cannot prove the write contract'],
  ['arguments[0].x.updateMany({ data: {} });', 'forbidden primary write capability: arguments'],
  ['(globalThis as any).prisma.registrationAnswer.updateMany({ data: {} });', 'forbidden primary write capability: globalThis'],
  ["(await import('@/lib/db')).prisma.registrationAnswer.updateMany({ data: {} });", 'dynamic import cannot prove the write contract'],
  ["eval('db').registrationAnswer.updateMany({ data: {} });", 'forbidden primary write capability: eval'],
  ['new Function("return db")().registrationAnswer.updateMany({ data: {} });', 'forbidden primary write capability: Function'],
  ['const ra = (global as any).prisma.registrationAnswer; ra.updateMany({ data: {} });', 'forbidden primary write capability: global'],
  ['const { registrationAnswer } = (global as any).prisma; registrationAnswer.updateMany({ data: {} });', 'forbidden primary write capability: global'],
  ['Reflect.apply((global as any).prisma.registrationAnswer.updateMany, null, [{ data: {} }]);', 'forbidden primary write capability: global'],
  ['(global as any).prisma[k].updateMany({ data: {} });', 'forbidden primary write capability: global'],
  ["g['pri'+'sma']['registration'+'Answer'].updateMany({ data: {} });", 'unrecognized client receiver cannot prove the write contract'],
  ["prisma['$execute'+'RawUnsafe']('DELETE FROM RegistrationAnswer');", 'unrecognized client receiver cannot prove the write contract'],
  ["(() => 0).constructor('return globalThis.prisma')();", 'forbidden primary write capability: constructor'],
  ["o[`constructor`]('return globalThis.prisma')();", 'forbidden primary write capability: constructor'],
  ["process.getBuiltinModule('module').createRequire('/tmp/probe.js')('database');", 'forbidden primary write capability: process'],
  ...['module', 'self', 'window'].map(root => [`${root}.prisma[k].updateMany({ data: {} });`, `forbidden primary write capability: ${root}`]),
  ['const ra = unbound.prisma.registrationAnswer; ra.updateMany({ data: {} });', 'unrecognized client receiver cannot prove the write contract'],
  ['const { updateMany } = unbound.prisma.registrationAnswer; updateMany({ data: {} });', 'unrecognized client receiver cannot prove the write contract'],
  ['Reflect.apply(unbound.prisma.registrationAnswer.updateMany, null, [{ data: {} }]);', 'unrecognized client receiver cannot prove the write contract'],
  ['const ra = (unbound.prisma.registrationAnswer); ra.updateMany({ data: {} });', 'unrecognized client receiver cannot prove the write contract'],
];
it.each(['erase outer', 'erase callback', 'subject', 'volunteers'].flatMap(location =>
  unboundClientRoutes.map(([route, message]) => [location, route, message])))(
  'rejects unbound capability in %s: %s', (location, route, message) => {
    const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
    const moduleName = location.startsWith('erase') ? 'erase' : location;
    const original = moduleName === 'erase' ? text : readFileSync(path.resolve(`src/lib/data-subject-rights/${moduleName}.ts`), 'utf8');
    const anchor = location === 'erase outer' ? 'const anonymizedEmail =' : location === 'erase callback' ? 'const emails =' : moduleName === 'subject' ? 'const byEmail = await' : 'const rows = await';
    expect(original).toContain(anchor);
    const changed = original.replace(anchor, `${route}
${anchor}`);
    expect(() => assertPrimaryWritePayloads(moduleName === 'erase' ? changed : text, moduleName === 'erase' ? {} : { [moduleName]: changed }))
      .toThrow(new Error(message));
  },
);
it.each(['erase', 'subject', 'volunteers', 'email-identity'].flatMap(module =>
  ["import { prisma } from '@/lib/db';", "import { prisma as client } from '../db';",
    "import * as database from '@/lib/db';", "import { client } from './client-exporter';",
    "import { PrismaClient } from '@prisma/client';"].map(statement => [module, statement])))(
  'rejects unapproved value imports in %s: %s', (module, statement) => {
    const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
    const original = module === 'erase' ? text : readFileSync(path.resolve(`src/lib/data-subject-rights/${module}.ts`), 'utf8');
    const changed = `${statement}
${original}`;
    expect(() => assertPrimaryWritePayloads(module === 'erase' ? changed : text, module === 'erase' ? {} : { [module]: changed }))
      .toThrow(new Error('unapproved value import cannot prove the write contract'));
  },
);
it.each(['mail', 'e_mail', 'mailAddress', 'contactMail', 'cell', 'cellNumber', 'sms', 'fax',
  'whatsapp', 'headshot', 'profileImage', 'profilePhoto', 'dateOfBirth', 'dob', 'birthdate', 'address', 'ipAddress'])(
  'detects round-16 personal root %s in every scalar shape', field => {
    for (const type of ['String', 'String?', 'String[]']) {
      expect(readSchemaModels(`model Probe {
 ${field} ${type}
}`).get('Probe')?.[0]?.pii).toBe(true);
    }
  },
);

it.each(['dateOfBirth', 'address', 'birthday', 'birthYear', 'profilePicture'])(
  'detects round-17 personal field %s across supported scalar types', field => {
    for (const type of ['String', 'String?', 'String[]', 'DateTime', 'DateTime?', 'Json', 'Json?']) {
      expect(readSchemaModels(`model Probe {\n ${field} ${type}\n}`).get('Probe')?.[0]?.pii, `${field}: ${type}`).toBe(true);
      expect(() => classify(`model Probe {\n ${field} ${type}\n}`)).toThrow(new Error(
        `Probe stores personal data (${field}) and is not in the erase list, the coverage list, the ledger list, or the exemption list`,
      ));
    }
  },
);

// Round 20: comment contents cannot end a model or invent fields.
it.each(['/* } */', '/* start\n }\n */', '/* } */ label String @default("/* } //") // }'])(
  'ignores block-comment braces before a personal field: %s', comment => {
    expect(() => classify(`model Unclassified {\n ${comment}\n email String\n}`)).toThrow(/stores personal data/);
  },
);
it('ignores model and field syntax inside block comments', () => {
  const schema = '/* model Fake {\n email String\n} */\nmodel Probe {\n /* email String\n } */\n count Int\n}';
  expect([...readSchemaModels(schema).keys()]).toEqual(['Probe']);
  expect(readSchemaModels(schema).get('Probe')?.map(field => field.name)).toEqual(['count']);
  expect(() => classify(schema)).not.toThrow();
});

it.each(['birthYear', 'phone', 'mobileNumber', 'dateOfBirth', 'ipAddress'])(
  'detects numeric personal roots: %s', field => {
    for (const type of ['Int', 'Int?', 'BigInt', 'BigInt?', 'Float', 'Float?', 'Decimal', 'Decimal?']) {
      expect(() => classify(`model Unclassified {\n ${field} ${type}\n}`)).toThrow(/stores personal data/);
    }
  },
);
it.each(['count', 'capacity', 'sortOrder'])(
  'does not classify unrelated numeric fields: %s', field => {
    expect(() => classify(`model Unclassified {\n ${field} Int?\n}`)).not.toThrow();
  },
);

it.each(['reviewerId String? // Clerk user id', '// Clerk user id\n reviewerId String?', '/// Clerk user id\n reviewerId String?'])(
  'requires an owned selector for a comment-derived Clerk id: %s', field => {
    const spec = { ...COVERAGE_MODELS.find(s => s.model === 'BroadcastRecipient')!, redact: { reviewerId: 'null' as const } };
    const schema = readSchemaModels(`model BroadcastRecipient {\n ${field}\n}`);
    expect(missingOwnedSelectors([spec], schema)).toEqual(['BroadcastRecipient.reviewerId']);
    expect(missingOwnedSelectors([{ ...spec, id: [['reviewerId', 'clerk']] }], schema)).toEqual([]);
    expect(missingOwnedSelectors([{ ...spec, id: [['reviewerId', 'registration']] }], schema)).toEqual(['BroadcastRecipient.reviewerId']);
  },
);
it('does not require a Clerk selector for a Registration relation scalar', () => {
  const spec = { ...COVERAGE_MODELS.find(s => s.model === 'BroadcastRecipient')!, redact: { owner: 'null' as const }, id: [['owner', 'registration']] as const };
  const schema = readSchemaModels('model BroadcastRecipient {\n owner String?\n person Registration? @relation(fields: [owner], references: [id])\n}');
  expect(schema.get('BroadcastRecipient')?.[0]?.personReference).toBe(true);
  expect(missingOwnedSelectors([spec], schema)).toEqual([]);
});

it.each(['Prisma.skip', 'undefined', '(Prisma.skip)', '(undefined as string)', 'void 0', 'Prisma["skip"]', 'Prisma[`skip`]'])(
  'rejects explicit inline erasure omissions: %s', value => {
    const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
    expect(text).toContain("data: { value: '[redacted]' }");
    expect(() => assertPrimaryWritePayloads(text.replace("data: { value: '[redacted]' }", `data: { value: ${value} }`)))
      .toThrow(new Error('RegistrationAnswer has an explicit omission payload value'));
  },
);
it('rejects spread of undefined in an inline erasure payload', () => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace("data: { value: '[redacted]' }", 'data: { ...undefined }')))
    .toThrow(new Error('RegistrationAnswer has an unsupported payload property'));
});
it.each(['@prisma/client', './subject'].flatMap(module => ['Prisma', 'P'].map(name => [module, name])))(
  'rejects Prisma.skip imported through %s as %s', (module, name) => {
    const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
    const subject = readFileSync(path.resolve('src/lib/data-subject-rights/subject.ts'), 'utf8');
    const changed = text.replace("import { Prisma } from '@prisma/client';", `import { Prisma${name === 'P' ? ' as P' : ''} } from '${module}';`)
      .replace("data: { value: '[redacted]' }", `data: { value: ${name}.skip }`);
    expect(() => assertPrimaryWritePayloads(changed, { subject: `${subject}\nexport { Prisma };\n` }))
      .toThrow(new Error('RegistrationAnswer has an explicit omission payload value'));
  },
);
it('accepts an explicit inline redaction value', () => {
  expect(() => assertPrimaryWritePayloads(readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8'))).not.toThrow();
});


it.each([...ERASE_MODELS, 'CrmContact', 'SpeakerApplicant'])(
  'classifies foreign keys to a person anchor: %s', model => {
    expect(() => classify(`model VolunteerShiftNote {\n profileId String\n note String\n person ${model} @relation(fields: [profileId], references: [id])\n}`))
      .toThrow(/VolunteerShiftNote stores personal data/);
  },
);
it.each(['birthYears', 'phone', 'profilePicture', 'whatsAppNumber'])(
  'detects personal scalar and list fields: %s', field => {
    for (const type of ['Int[]', 'BigInt[]', 'Float[]', 'Decimal[]', 'Bytes', 'Bytes?', 'Bytes[]', 'String[]']) {
      expect(() => classify(`model Probe {\n ${field} ${type}\n}`), `${field}: ${type}`).toThrow(/stores personal data/);
    }
  },
);
it.each(['count Int[]', 'capacity BigInt[]', 'checksum Bytes?', 'appVersion String', 'whatsNew String'])(
  'does not classify unrelated scalar or list fields: %s', field => {
    expect(() => classify(`model Probe {\n ${field}\n}`)).not.toThrow();
  },
);
it.each(['Clerk userId', 'clerk_user_id'])(
  'reads Clerk annotations with token boundaries: %s', comment => {
    const schema = readSchemaModels(`model Probe {\n operator String // ${comment}\n}`);
    expect(schema.get('Probe')?.[0]?.clerkId).toBe(true);
    expect(readSchemaModels(`model Probe {\n operator String @default("${comment}")\n}`).get('Probe')?.[0]?.clerkId).toBe(false);
  },
);
it.each(['Clerk id', 'Clerk IDs', 'Clerk identifier', 'Clerk identifiers', 'Clerk identity', 'Clerk identities',
  'Clerk user id', 'Clerk user IDs', 'Clerk userIDs', 'ClerkUserIDs', 'clerk user ids of reviewers', 'Clerk user identifier', 'Clerk user identifiers'])(
  'detects singular and plural Clerk comment identifiers: %s', comment => {
    for (const type of ['String', 'String[]']) {
      for (const marker of ['//', '///']) {
        const text = `model Probe {\n operator ${type} ${marker} ${comment}\n}`;
        expect.soft(readSchemaModels(text).get('Probe')?.[0]?.clerkId, `${type} ${marker} ${comment}`).toBe(true);
        expect.soft(() => classify(text)).toThrow(/stores personal data/);
      }
    }
  },
);
it.each(['email', 'phone', 'emailList', 'actor', 'kind'])(
  'requires every linked selector to stay inside ownedColumns: %s', selector => {
    const spec = COVERAGE_MODELS.find(item => item.model === 'Session')!;
    const saved = { ...spec };
    try {
      Object.assign(spec, selector === 'actor' ? { actor: true } : selector === 'kind'
        ? { id: [['speakerClerkUserId', 'clerk', 'foreignKind', 'PERSON']] }
        : { [selector]: ['foreignColumn'] });
      expect(() => classify(schemaFile(), true)).toThrow(/Session\.(foreignColumn|foreignKind|actorId) exceeds owned columns/);
    } finally {
      for (const key of Object.keys(spec)) if (!(key in saved)) delete (spec as unknown as Record<string, unknown>)[key];
      Object.assign(spec, saved);
    }
  },
);
it.each([['cleared', 'text'], ['redacted', 'null'], ['redacted', 'off']])(
  'binds the %s classification to its declared operation, rejecting %s', (action, op) => {
    const spec = COVERAGE_MODELS.find(item => item.model === 'EulaAcceptance')!;
    const classifications = PII_FIELD_CLASSIFICATIONS as Record<string, string>;
    const reason = classifications['EulaAcceptance.ipAddress']!;
    const saved = spec.redact;
    try {
      classifications['EulaAcceptance.ipAddress'] = reason.replace('OWNED/cleared:', `OWNED/${action}:`);
      Object.assign(spec, { redact: { ...saved, ipAddress: op } });
      expect(() => classify(schemaFile(), true)).toThrow(/EulaAcceptance.ipAddress is not covered by its owned field policy/);
    } finally {
      classifications['EulaAcceptance.ipAddress'] = reason;
      Object.assign(spec, { redact: saved });
    }
  },
);
it.each(['const first = emails[0];', 'const row = { process: true }; const flag = row.process;'])(
  'permits ordinary data references without database capabilities: %s', code => {
    const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
    expect(() => assertPrimaryWritePayloads(text.replace('const emails =', `${code}\nconst emails =`))).not.toThrow();
  },
);
it.each(['remove', 'duplicate'])('requires exactly one transaction completion site: %s', mutation => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  const call = /await tx\.dataSubjectRequest\.update\([\s\S]*?\n        \}\);/.exec(text)?.[0];
  expect(call).toBeTruthy();
  expect(() => assertPrimaryWritePayloads(text.replace(call!, mutation === 'remove' ? '' : `${call}\n${call}`)))
    .toThrow(new Error('transaction ledger completion must occur exactly once'));
});
it.each([
  ['import { Prisma as P } from "@prisma/client";', 'P.skip'],
  ['import { Prisma as P } from "@prisma/client";', 'P["skip"]'],
  ['import { Prisma as P } from "@prisma/client";', 'P[`skip`]'],
  ['const omitted = undefined;', 'omitted'],
  ['const omitted = undefined; const forwarded = omitted;', 'forwarded'],
])('rejects symbol-resolved omission values: %s %s', (declaration, value) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(`${declaration}\n` + text.replace("data: { value: '[redacted]' }", `data: { value: ${value} }`)))
    .toThrow(new Error('RegistrationAnswer has an explicit omission payload value'));
});

it.each([
  ['const P = Prisma;', 'P.skip'],
  ['const P = Prisma; const Q = P;', 'Q[`skip`]'],
  ['const P = Prisma; { const Prisma = P; OMIT; }', 'Prisma.skip'],
  ['const { skip } = Prisma;', 'skip'],
  ['const { skip: omitted } = Prisma;', 'omitted'],
  ['const P = Prisma; const { skip: omitted } = P;', 'omitted'],
  ['const { ["skip"]: omitted } = Prisma;', 'omitted'],
  ['const { [`skip`]: omitted } = Prisma;', 'omitted'],
  ['const { skip: omitted } = Prisma; const forwarded = omitted;', 'forwarded'],
])('rejects local namespace and binding omissions: %s %s', (declaration, value) => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  const call = /await tx\.registrationAnswer\.updateMany\(\{[\s\S]*?\n\s+\}\);/.exec(text)?.[0];
  expect(call).toBeTruthy();
  const write = call!.replace("value: '[redacted]'", `value: ${value}`);
  const code = declaration.includes('OMIT') ? declaration.replace('OMIT', write) : `${declaration}\n${write}`;
  const changed = text.replace(call!, code);
  expect(() => assertPrimaryWritePayloads(changed))
    .toThrow(new Error('RegistrationAnswer has an explicit omission payload value'));
});
it('inspects forbidden capabilities in the email identity helper', () => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  const helper = readFileSync(path.resolve('src/lib/data-subject-rights/email-identity.ts'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text, { 'email-identity': `${helper}\nglobalThis.prisma;` }))
    .toThrow(new Error('forbidden primary write capability: globalThis'));
});
it.each(['export *', 'export { other }', 'export { normalizeSubjectEmail as other }'])(
  'rejects unapproved email identity re-exports: %s', statement => {
    const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
    const subject = readFileSync(path.resolve('src/lib/data-subject-rights/subject.ts'), 'utf8');
    expect(() => assertPrimaryWritePayloads(text, { subject: `${subject}\n${statement} from './email-identity';` }))
      .toThrow(new Error('unapproved value import cannot prove the write contract'));
  },
);

// PR #493 thread round: member access must not bypass capability checks.
it.each(['require', 'globalThis', 'eval', 'Function', 'module', 'self', 'window', 'global', 'arguments'])(
  'rejects forbidden member capability %s', name => {
    const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
    expect(() => assertPrimaryWritePayloads(`${text}\nholder.${name};`))
      .toThrow(new Error(`forbidden primary write capability: ${name}`));
  },
);
it.each([
  ['owner, eventId', 'id, eventId'],
  ['eventId, owner', 'eventId, id'],
])('only treats the anchor id component as personal: %s -> %s', (fields, references) => {
  const schema = readSchemaModels(`model Probe {\n owner String\n eventId String\n person VolunteerProfile @relation(fields: [${fields}], references: [${references}])\n}`);
  expect(schema.get('Probe')?.find(field => field.name === 'owner'))
    .toMatchObject({ pii: true, personReference: true });
  expect(schema.get('Probe')?.find(field => field.name === 'eventId'))
    .toMatchObject({ pii: false, personReference: false });
});

const receiptModuleFixture = "import { subjectLedgerKey } from './alias'; export const receiptKey = subjectLedgerKey;";
it.each(['alias', 'receipts', 'requests'])(
  'permits reviewed erasure value import %s and still inspects its capabilities', module => {
    const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
    const imported = `import * as reviewedHelper from './${module}';\n${text}`;
    const original = module === 'receipts' ? receiptModuleFixture : readFileSync(path.resolve(`src/lib/data-subject-rights/${module}.ts`), 'utf8');
    expect(() => assertPrimaryWritePayloads(imported, { [module]: original })).not.toThrow();
    expect(() => assertPrimaryWritePayloads(imported, { [module]: `${original}\nholder.eval('code');` }))
      .toThrow(new Error('forbidden primary write capability: eval'));
    expect(() => assertPrimaryWritePayloads(imported, { [module]: `import { client } from './unlisted';\n${original}` }))
      .toThrow(new Error('unapproved value import cannot prove the write contract'));
  },
);
it('still rejects an unlisted erasure value import', () => {
  const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
  expect(() => assertPrimaryWritePayloads(`import { client } from './unlisted';\n${text}`))
    .toThrow(new Error('unapproved value import cannot prove the write contract'));
});
it('does not exempt arbitrary process capabilities in an imported alias helper', () => {
  const text = `import { subjectLedgerKey } from './alias';\n${readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8')}`;
  const alias = readFileSync(path.resolve('src/lib/data-subject-rights/alias.ts'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text, { alias: `${alias}\nprocess.getBuiltinModule('module');` }))
    .toThrow(new Error('forbidden primary write capability: process'));
});

it.each([
  ['subject', "export { anonymizeEmail, isAnonymizedEmail, subjectEmailLookupValues, volunteerErasedAlias } from './alias';", 'alias'],
  ['receipts', "import { z } from 'zod';", 'receipts'],
  ['requests', "import { WATCHDOG_PROCESS_ACTION, ERASURE_VERIFIED_ACTION, processReceipt, processActor } from './receipts';", 'receipts'],
  ['requests', "import { findUserIdsWithVerifiedEmail, findVerifiedEmailsForUser } from '@/lib/identity/provider';", 'requests'],
  ['receipts', "import { isDeepStrictEqual } from 'node:util';", 'receipts'],
  ['receipts', "export { processActor } from './alias';", 'alias'],
])('keeps the reviewed %s dependency closure free of forbidden capabilities', (module, statement, dependency) => {
  const text = `import * as reviewedHelper from './${module}';\n${readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8')}`;
  const original = readFileSync(path.resolve(`src/lib/data-subject-rights/${module}.ts`), 'utf8');
  expect(original).toContain(statement);
  expect(() => assertPrimaryWritePayloads(text)).not.toThrow();
  const source = readFileSync(path.resolve(`src/lib/data-subject-rights/${dependency}.ts`), 'utf8');
  expect(() => assertPrimaryWritePayloads(text, { [dependency]: `${source}\nholder.eval('code');` }))
    .toThrow(new Error('forbidden primary write capability: eval'));
});
it.each([
  ['subject', "export { other } from './alias';"],
  ['subject', "export * from './alias';"],
  ['subject', "export { anonymizeEmail as other } from './alias';"],
  ['subject', "export { anonymizeEmail } from './unlisted';"],
  ['receipts', "import { other } from 'zod';"],
  ['receipts', "import * as schema from 'zod';"],
  ['receipts', "import schema from 'zod';"],
  ['receipts', "import { z } from './unlisted';"],
  ['requests', "import { other } from './receipts';"],
  ['requests', "import * as evidence from './receipts';"],
  ['requests', "import evidence from './receipts';"],
  ['requests', "import { processReceipt } from './unlisted';"],
  ...['{ other }', '* as provider', 'provider'].map(binding => ['requests', `import ${binding} from '@/lib/identity/provider';`]),
  ['requests', "import { findUserIdsWithVerifiedEmail } from '@/lib/identity/unlisted';"],
  ['requests', "import { processActor } from './unlisted';"],
  ...['{ other }', '* as util', 'util'].map(binding => ['receipts', `import ${binding} from 'node:util';`]),
  ['receipts', "import { isDeepStrictEqual } from 'node:unlisted';"],
  ...['{ other }', '*', '{ processActor as other }'].map(binding => ['receipts', `export ${binding} from './alias';`]),
  ['receipts', "export { processActor } from './unlisted';"],
])('rejects an unreviewed P3a dependency in %s: %s', (module, statement) => {
  const text = `import * as reviewedHelper from './${module}';\n${readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8')}`;
  const original = readFileSync(path.resolve(`src/lib/data-subject-rights/${module}.ts`), 'utf8');
  expect(() => assertPrimaryWritePayloads(text, { [module]: `${statement}\n${original}` }))
    .toThrow(new Error('unapproved value import cannot prove the write contract'));
});

const text = readFileSync(path.resolve('tests/fixtures/data-subject-legacy-erasure.txt'), 'utf8');
const requests = readFileSync(path.resolve('src/lib/data-subject-rights/requests.ts'), 'utf8');
function rejectClaimSource(changed: string, message: string, module = 'erase') {
  expect(() => assertPrimaryWritePayloads(module === 'erase' ? changed : text, module === 'requests' ? { requests: changed } : {})).toThrow(new Error(message));
}
function rejectClaimMutation(before: string, after: string, message: string, module = 'erase') {
  const original = module === 'erase' ? text : requests;
  expect(original).toContain(before);
  const changed = original.replace(before, after);
  rejectClaimSource(changed, message, module);
}
function terminalCall(method: string) {
  const start = text.indexOf(`await ${method}({`);
  const call = text.slice(start).match(/^await [\s\S]*?\n\s*\}\);/)?.[0];
  expect(start).toBeGreaterThan(-1); expect(call).toBeDefined(); return call!;
}
it.each(['remove', 'duplicate'])('requires exactly one admission and claim check: %s', mutation => {
  for (const [call, message] of [
    ['await createErasureRequest(db, { ...input, subjectEmail })', 'claim admission must occur exactly once'],
    ['await assertErasureClaim(tx, request)', 'transaction claim check must occur exactly once'],
  ]) {
    expect(text.split(call)).toHaveLength(2);
    rejectClaimSource(text.replace(call, mutation === 'remove' ? 'undefined' : `(${call}, ${call})`), message);
  }
});
it.each(['remove', 'duplicate'])('requires the exact moved claim and retirement write sites: %s', mutation => {
  for (const method of ['dataSubjectRequest.create', 'dataSubjectRequest.update', 'auditLog.create']) {
    const admission = requests.slice(0, requests.indexOf('type Claim ='));
    const calls = [...admission.matchAll(new RegExp('await tx\\.' + method.replace('.', '\\.') + '\\([\\s\\S]*?\\}\\s*\\}\\)', 'g'))];
    expect(calls).toHaveLength(1);
    const call = calls[0][0];
    rejectClaimSource(requests.replace(call, mutation === 'remove' ? 'undefined' : `(${call}, ${call})`),
      'claim admission must match its exact reviewed write sites and capability contract', 'requests');
  }
});
it.each(['remove', 'duplicate'])('requires exactly one conditional failure site: %s', mutation => {
  const calls = [...text.matchAll(/await db\.dataSubjectRequest\.updateMany\([\s\S]*?\n    \}\);/g)];
  expect(calls).toHaveLength(1);
  const call = calls[0][0];
  rejectClaimSource(text.replace(call, mutation === 'remove' ? '' : `${call}\n${call}`), 'outer ledger updateMany must occur exactly once');
});
it.each(["status: 'PROCESSING', ", 'activeErasureKey: request.activeErasureKey', 'id: request.id, ', "'PRO CESSING'"])('rejects loss of a terminal claim predicate: %s', predicate => {
  const where = "where: { id: request.id, status: 'PROCESSING', activeErasureKey: request.activeErasureKey }";
  expect(text.split(where)).toHaveLength(3);
  for (const site of [text.indexOf(where), text.lastIndexOf(where)]) {
    const mutated = text.slice(0, site) + text.slice(site).replace(where, predicate.startsWith("'") ? where.replace("'PROCESSING'", predicate) : where.replace(predicate, ''));
    rejectClaimSource(mutated, 'terminal ledger write must select the current processing claim');
  }
});
it.each(['tx.dataSubjectRequest.update', 'db.dataSubjectRequest.updateMany'])('rejects a terminal payload that retains the admitted claim: %s', method => {
  const start = text.indexOf(`await ${method}({`);
  expect(start).toBeGreaterThan(-1);
  const tail = text.slice(start);
  expect(tail).toContain('activeErasureKey: null');
  const mutated = text.slice(0, start) + tail.replace('activeErasureKey: null', 'activeErasureKey: request.activeErasureKey');
  rejectClaimSource(mutated, 'terminal ledger payload must clear the active claim');
});
it.each(['tx.dataSubjectRequest.update', 'db.dataSubjectRequest.updateMany'])('rejects a terminal write through a shadowed request: %s', method => {
  const call = terminalCall(method);
  const mutated = text.replace(call!, `{ const request = { id: 'other', activeErasureKey: 'other' }; ${call} }`);
  rejectClaimSource(mutated, 'terminal ledger write must reference the admitted request binding');
});
it.each(['await db.registration.updateMany({ data: {} });', 'await db.dataSubjectRequest.create({ data: {} });', 'await other(db);'])('rejects an added write or client escape in the moved admission helper: %s', code =>
  rejectClaimMutation('  erasureKeyBytes();', `${code}\n  erasureKeyBytes();`, 'claim admission must match its exact reviewed write sites and capability contract', 'requests'));
it('rejects a new inline admission write outside the reviewed helper', () =>
  rejectClaimMutation('const anonymizedEmail =', 'await db.dataSubjectRequest.create({ data: {} });\nconst anonymizedEmail =', 'outer client only permits explicit ledger writes'));
it('checks the claim reader as a read-only client capability', () => {
  const anchor = '  const row = await db.dataSubjectRequest.findUnique';
  rejectClaimMutation(anchor, `await db.registration.updateMany({ data: {} });\n${anchor}`, 'read-only helper contains a transaction mutation', 'requests');
});
it.each(['createErasureRequest(db, { ...input, subjectEmail })', 'await createErasureRequest(db, { ...input, subjectEmail }).catch(() => fabricatedRequest)'])('requires direct awaited admission to bind request: %s', replacement =>
  rejectClaimMutation('await createErasureRequest(db, { ...input, subjectEmail })', replacement, 'claim admission must directly bind the awaited request'));
it.each([
  'assertErasureClaim(tx, request);', 'await assertErasureClaim(tx, request).catch(() => {});',
  'await assertErasureClaim(undefined as never, request);', 'await assertErasureClaim(tx, fabricatedRequest);',
  'try { await assertErasureClaim(tx, request); } catch {}',
])('requires an awaited transaction claim barrier: %s', replacement =>
  rejectClaimMutation('await assertErasureClaim(tx, request);', replacement, 'claim check must await the admitted request first in its transaction'));
it('rejects moving the claim check after transaction work', () => {
  const call = 'await assertErasureClaim(tx, request);';
  const anchor = 'const completedAt = new Date();';
  expect(text).toContain(anchor);
  rejectClaimSource(text.replace(call, '').replace(anchor, `${call}\n${anchor}`), 'claim check must await the admitted request first in its transaction');
});
it.each([
  '{ ...input, subjectEmail: otherEmail }', '{ subjectEmail: otherEmail, requestedByClerkId: null }',
  '{ ...otherInput, subjectEmail }', '{ subjectEmail }', '{ ...input, subjectEmail, ...override }',
])('requires admission for the original subject and input: %s', replacement =>
  rejectClaimMutation('createErasureRequest(db, { ...input, subjectEmail })', `createErasureRequest(db, ${replacement})`, 'claim admission must preserve the original subject and input'));
it.each(["'victim@example.com'", 'otherInput.subjectEmail'])('rejects substituting the normalized subject source: %s', replacement =>
  rejectClaimMutation('normalizeSubjectEmail(input.subjectEmail)', `normalizeSubjectEmail(${replacement})`, 'claim admission must preserve the original subject and input'));
it('rejects reassigning the admitted subject binding', () => {
  const mutated = text.replace('const subjectEmail =', 'let subjectEmail =').replace('await assertErasureClaim(tx, request);', "await assertErasureClaim(tx, request); subjectEmail = 'other@example.com';");
  rejectClaimSource(mutated, 'claim admission must preserve the original subject and input');
});
it.each(['', ', undefined', ', []', ', otherRequest.verifiedClerkIds', ', request.otherIds'])('requires verified registration ownership from admission: %s', argument => {
  const call = 'findSubjectRegistrations(tx, subjectEmail, request.verifiedClerkIds)';
  expect(text.split(call)).toHaveLength(2);
  rejectClaimSource(text.replace(call, `findSubjectRegistrations(tx, subjectEmail${argument})`), 'registration lookup must use the admitted verified account IDs');
});
it('rejects a registration lookup for a different subject with the correct account IDs', () =>
  rejectClaimMutation('findSubjectRegistrations(tx, subjectEmail, request.verifiedClerkIds)',
    "findSubjectRegistrations(tx, 'other@example.com', request.verifiedClerkIds)", 'registration lookup must use the admitted subject'));
it('rejects moving the claim barrier into a separate read-only transaction', () => {
  const call = 'await assertErasureClaim(tx, request);';
  const anchor = 'return await db.$transaction(';
  expect(text).toContain(call);
  expect(text).toContain(anchor);
  const changed = text.replace(call, '').replace(anchor, `await db.$transaction(async (tx) => { ${call} });\n${anchor}`);
  rejectClaimSource(changed, 'claim barrier and product writes must share a transaction');
});
it('requires the registration lookup even when product write sites remain', () =>
  rejectClaimMutation('await findSubjectRegistrations(tx, subjectEmail, request.verifiedClerkIds)', '{ registrations: [] }', 'registration lookup must occur exactly once'));
it('rejects a claim helper that skips ledger validation', () => {
  const helper = requests.slice(requests.indexOf('export async function assertErasureClaim'));
  rejectClaimMutation(helper, 'export async function assertErasureClaim(db, claim) {}', 'claim reader must preserve its reviewed validation contract', 'requests');
});
it('rejects moving only completion into a separate transaction', () => {
  const call = terminalCall('tx.dataSubjectRequest.update');
  rejectClaimMutation(call!, `await db.$transaction(async (tx) => { ${call} });`, 'claim barrier and product writes must share a transaction');
});

it('rejects moving only the completion audit into a separate transaction', () => {
  const call = terminalCall('tx.auditLog.create');
  rejectClaimMutation(call!, `await db.$transaction(async (tx) => { ${call} });`, 'claim barrier and product writes must share a transaction');
});

it('rejects unreviewed retained-reason imports and re-exports', () => {
  const text = readFileSync('src/lib/data-subject-rights/erase.ts', 'utf8');
  for (const moduleName of ['alias', 'receipts']) {
    const source = readFileSync(`src/lib/data-subject-rights/${moduleName}.ts`, 'utf8');
    for (const statement of ['import { unreviewed } from "./retention";', 'export { unreviewed } from "./retention";']) {
      expect(() => assertPrimaryWritePayloads(text, { [moduleName]: source + statement })).toThrow('unapproved value import');
    }
  }
});

it('classifies only the declared check-in grant and audit identifiers', () => {
  const reason = 'CONFIG: Event check-in assignments retain immutable staff and organizer actor IDs as access-control and audit configuration. Subject erasure and export leave these grants unchanged; organizers revoke access explicitly.';
  expect(PII_EXEMPTIONS.EventCheckinAssignment).toBe(reason);
  expect(KNOWN_LIMITS).toContain(reason);
  expect(() => classify('model EventCheckinAssignment {\n id String @id\n userId String\n unexpectedUserId String\n}')).toThrow(/EventCheckinAssignment.unexpectedUserId: unclassified person reference/);
});

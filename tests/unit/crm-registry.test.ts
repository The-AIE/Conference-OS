/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { CrmPipelineStage, CrmSubjectKind } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  appliesToRoleWriteFields,
  incomingSubjectKindWriteFields,
  isCrmSubjectKindKey,
  optionalSubjectKindWriteFields,
  PIPELINE_STAGE_ENUM_TO_KEY,
  PIPELINE_STAGE_REGISTRY,
  resolveSubjectKindKey,
  SUBJECT_KIND_ENUM_TO_KEY,
  SUBJECT_KIND_REGISTRY,
  subjectKindWriteFields,
  toLegacyPipelineStage,
  toLegacySubjectKind,
  toPipelineStageKey,
  toSubjectKindKey,
  type CrmSubjectKindKey,
} from '../../src/lib/crm/registry';

describe('CRM subject registry (kernel P1)', () => {
  it('round-trips every Prisma CrmSubjectKind through key converters', () => {
    const values = Object.values(CrmSubjectKind);
    expect(values.length).toBeGreaterThan(0);
    for (const enumValue of values) {
      const key = toSubjectKindKey(enumValue);
      expect(isCrmSubjectKindKey(key)).toBe(true);
      expect(toLegacySubjectKind(key)).toBe(enumValue);
      expect(SUBJECT_KIND_REGISTRY[key].enumValue).toBe(enumValue);
    }
  });

  it('resolveSubjectKindKey prefers the string companion over the enum', () => {
    expect(
      resolveSubjectKindKey({
        subjectKindKey: 'partner',
        subjectKind: 'REGISTRATION',
      }),
    ).toBe('partner');
  });

  it('resolveSubjectKindKey falls back to converting the enum when the key is null', () => {
    expect(
      resolveSubjectKindKey({
        subjectKindKey: null,
        subjectKind: 'SPONSOR_CONTACT',
      }),
    ).toBe('sponsor_contact');
    expect(
      resolveSubjectKindKey({
        subjectKindKey: undefined,
        subjectKind: 'EVENT_SPONSOR',
      }),
    ).toBe('event_sponsor');
  });

  it('resolveSubjectKindKey returns null when neither column is usable', () => {
    expect(
      resolveSubjectKindKey({ subjectKindKey: null, subjectKind: null }),
    ).toBeNull();
    expect(
      resolveSubjectKindKey({
        subjectKindKey: 'not_a_kind',
        subjectKind: 'ALSO_NOT',
      }),
    ).toBeNull();
  });

  it('registry is exhaustive over the Prisma enum', () => {
    const enumValues = Object.values(CrmSubjectKind).sort();
    const mappedEnums = Object.keys(SUBJECT_KIND_ENUM_TO_KEY).sort();
    expect(mappedEnums).toEqual(enumValues);

    const registryEnums = Object.values(SUBJECT_KIND_REGISTRY)
      .map((entry) => entry.enumValue)
      .sort();
    expect(registryEnums).toEqual(enumValues);

    // A missing mapping would fail the satisfies Record<CrmSubjectKind, …>
    // on SUBJECT_KIND_ENUM_TO_KEY at typecheck. Runtime twin:
    const missing = enumValues.filter(
      (value) => !(value in SUBJECT_KIND_ENUM_TO_KEY),
    );
    expect(missing).toEqual([]);
  });

  it('dual-write helper emits both columns in agreement', () => {
    const payload = subjectKindWriteFields('VENDOR');
    expect(payload).toEqual({
      subjectKind: 'VENDOR',
      subjectKindKey: 'vendor',
    });
    expect(toLegacySubjectKind(payload.subjectKindKey)).toBe(payload.subjectKind);

    const optional = optionalSubjectKindWriteFields('SPEAKER');
    expect(optional.subjectKind).toBe('SPEAKER');
    expect(optional.subjectKindKey).toBe('speaker');
    expect(optionalSubjectKindWriteFields(null)).toEqual({
      subjectKind: null,
      subjectKindKey: null,
    });

    const role = appliesToRoleWriteFields('VOLUNTEER');
    expect(role).toEqual({
      appliesToRole: 'VOLUNTEER',
      appliesToRoleKey: 'volunteer',
    });

    const incoming = incomingSubjectKindWriteFields('PARTNER');
    expect(incoming).toEqual({
      incomingSubjectKind: 'PARTNER',
      incomingSubjectKindKey: 'partner',
    });
  });

  it('every registry key is the lowercase form of its enum counterpart', () => {
    for (const [key, entry] of Object.entries(SUBJECT_KIND_REGISTRY)) {
      expect(key).toBe(entry.enumValue.toLowerCase());
    }
  });
});

describe('CRM pipeline stage registry (kernel P1)', () => {
  it('round-trips every Prisma CrmPipelineStage through key converters', () => {
    for (const enumValue of Object.values(CrmPipelineStage)) {
      const key = toPipelineStageKey(enumValue);
      expect(toLegacyPipelineStage(key)).toBe(enumValue);
      expect(PIPELINE_STAGE_REGISTRY[key].enumValue).toBe(enumValue);
    }
    expect(Object.keys(PIPELINE_STAGE_ENUM_TO_KEY).sort()).toEqual(
      Object.values(CrmPipelineStage).sort(),
    );
  });
});

describe('CRM registry exhaustiveness type contract', () => {
  it('SUBJECT_KIND_ENUM_TO_KEY covers every enum variant (delete-an-entry would fail typecheck)', () => {
    // Assignability proof: a value of type Record<CrmSubjectKind, CrmSubjectKindKey>
    // cannot be constructed if any enum variant is missing.
    const covered: Record<CrmSubjectKind, CrmSubjectKindKey> =
      SUBJECT_KIND_ENUM_TO_KEY;
    expect(Object.keys(covered)).toHaveLength(Object.values(CrmSubjectKind).length);
  });
});

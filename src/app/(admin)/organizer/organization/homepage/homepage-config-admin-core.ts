/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { types as nodeTypes } from 'node:util';

import { MAX_HOMEPAGE_CONFIG_BYTES } from '@/lib/homepage-config-schema';
import type { HomepageAdminRow } from './homepage-order-core';

const MAX_IDENTIFIER_LENGTH = 200;
const MAX_TIMESTAMP_LENGTH = 64;
const CONFIG_INPUT_KEYS = new Set([
  'organizationId',
  'id',
  'key',
  'type',
  'updatedAt',
  'configJson',
]);

export interface HomepageConfigSaveInput {
  organizationId: string;
  id: string;
  key: string;
  type: string;
  updatedAt: string;
  configJson: string;
}

export interface HomepageConfigAdminRow extends HomepageAdminRow {
  configEditable: boolean;
  acceptedConfigShape: string | null;
  configJson: string;
  normalizedConfigJson: string | null;
}

export type HomepageConfigInputValidationResult =
  | { ok: true; value: HomepageConfigSaveInput; config: unknown }
  | { ok: false };

function isProxy(value: object): boolean {
  try {
    return nodeTypes.isProxy(value);
  } catch {
    return true;
  }
}

function readExactDataRecord(
  value: unknown,
): Record<string, PropertyDescriptor> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || isProxy(value)) {
    return null;
  }

  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;

    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== CONFIG_INPUT_KEYS.size ||
      keys.some((key) => typeof key !== 'string' || !CONFIG_INPUT_KEYS.has(key))
    ) {
      return null;
    }

    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const key of CONFIG_INPUT_KEYS) {
      const descriptor = descriptors[key];
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return null;
    }
    return descriptors;
  } catch {
    return null;
  }
}

function isBoundedIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    value.trim() === value
  );
}

function isExactIsoTimestamp(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_TIMESTAMP_LENGTH
  ) {
    return false;
  }
  const timestamp = new Date(value);
  return Number.isFinite(timestamp.getTime()) && timestamp.toISOString() === value;
}

/** Parse the separate config Server Action payload as hostile input. */
export function validateHomepageConfigSaveInput(
  input: unknown,
): HomepageConfigInputValidationResult {
  const fields = readExactDataRecord(input);
  if (!fields) return { ok: false };

  const organizationId = fields.organizationId!.value;
  const id = fields.id!.value;
  const key = fields.key!.value;
  const type = fields.type!.value;
  const updatedAt = fields.updatedAt!.value;
  const configJson = fields.configJson!.value;

  if (
    !isBoundedIdentifier(organizationId) ||
    !isBoundedIdentifier(id) ||
    !isBoundedIdentifier(key) ||
    !isBoundedIdentifier(type) ||
    !isExactIsoTimestamp(updatedAt) ||
    typeof configJson !== 'string' ||
    new TextEncoder().encode(configJson).byteLength > MAX_HOMEPAGE_CONFIG_BYTES
  ) {
    return { ok: false };
  }

  let config: unknown;
  try {
    config = JSON.parse(configJson) as unknown;
  } catch {
    return { ok: false };
  }

  return {
    ok: true,
    value: { organizationId, id, key, type, updatedAt, configJson },
    config,
  };
}

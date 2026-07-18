/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const TICKET_TYPE_CONFIG_FIELDS = [
  'description',
  'price',
  'quantity',
  'isScholarship',
  'isComped',
  'isVirtual',
  'saleStartsAt',
  'saleEndsAt',
  'espTagId',
];

export function databaseIdentity(databaseUrl) {
  const parsed = new URL(databaseUrl);
  const hostname = parsed.hostname.replace('-pooler.', '.');
  return `${hostname}${parsed.pathname}`;
}

export function ticketTypeConfigFromSource(ticketType) {
  return Object.fromEntries(
    TICKET_TYPE_CONFIG_FIELDS.map((field) => [field, ticketType[field] ?? null])
  );
}

function comparableValue(value) {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value;
}

export function diffTicketTypeConfig(sourceConfig, targetTicketType) {
  return TICKET_TYPE_CONFIG_FIELDS.flatMap((field) => {
    const sourceValue = comparableValue(sourceConfig[field]);
    const targetValue = comparableValue(targetTicketType[field] ?? null);

    return sourceValue === targetValue
      ? []
      : [{ field, from: targetValue, to: sourceValue }];
  });
}

export function assertUniqueTicketTypeNames(ticketTypes, databaseLabel) {
  const seen = new Set();
  for (const ticketType of ticketTypes) {
    if (seen.has(ticketType.name)) {
      throw new Error(
        `${databaseLabel} has duplicate ticket type name "${ticketType.name}"; refusing an ambiguous sync.`
      );
    }
    seen.add(ticketType.name);
  }
}

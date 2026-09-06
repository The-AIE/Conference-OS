/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, type ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import type { SectionDataLoader } from '@/lib/homepage-section-data';
import { createLogger } from '@/lib/logger';

const log = createLogger('homepage-program-days');

const DEFAULT_EVENT_TIMEZONE = 'America/New_York';

export interface ProgramDaysConfig {
  eyebrow: string;
  title: string;
}

export interface ProgramDayRow {
  id: string;
  key: string;
  title: string;
  description: string | null;
  location: string | null;
  date: string;
  precision: 'DAY' | 'MONTH';
  orderIndex: number;
}

export interface ProgramDaysSectionData {
  timezone: string;
  rows: ProgramDayRow[];
}

declare module '@/lib/homepage-section-data' {
  interface SectionData {
    programDays?: ProgramDaysSectionData;
  }
}

const DEFAULT_CONFIG: Readonly<ProgramDaysConfig> = Object.freeze({
  eyebrow: 'What the event looks like',
  title: 'Four days in Raleigh, and a head start in March.',
});

function ownNonEmptyString(
  config: unknown,
  key: keyof ProgramDaysConfig,
): string | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;

  try {
    if (!Object.prototype.hasOwnProperty.call(config, key)) return null;
    const value = Reflect.get(config, key);
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function parseProgramDaysConfig(
  config: Record<string, unknown>,
): ProgramDaysConfig {
  return {
    eyebrow: ownNonEmptyString(config, 'eyebrow') ?? DEFAULT_CONFIG.eyebrow,
    title: ownNonEmptyString(config, 'title') ?? DEFAULT_CONFIG.title,
  };
}

function resolveEventTimezone(value: unknown): string {
  if (typeof value === 'string') {
    const candidate = value.trim();
    if (candidate.length > 0) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(0);
        return candidate;
      } catch {
        // Fall through to the Event model's repository default.
      }
    }
  }
  return DEFAULT_EVENT_TIMEZONE;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function optionalString(value: unknown): string | null {
  return nonEmptyString(value);
}

function usableProgramDay(value: unknown): ProgramDayRow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  try {
    const id = nonEmptyString(Reflect.get(value, 'id'));
    const key = nonEmptyString(Reflect.get(value, 'key'));
    const title = nonEmptyString(Reflect.get(value, 'title'));
    const date = nonEmptyString(Reflect.get(value, 'date'));
    const precision = Reflect.get(value, 'precision');
    const orderIndex = Reflect.get(value, 'orderIndex');
    if (
      !id ||
      !key ||
      !title ||
      !date ||
      (precision !== 'DAY' && precision !== 'MONTH') ||
      !Number.isSafeInteger(orderIndex) ||
      Number.isNaN(new Date(date).getTime())
    ) {
      return null;
    }

    return {
      id,
      key,
      title,
      description: optionalString(Reflect.get(value, 'description')),
      location: optionalString(Reflect.get(value, 'location')),
      date,
      precision,
      orderIndex: orderIndex as number,
    };
  } catch {
    return null;
  }
}

function readProgramDaysData(value: unknown): ProgramDaysSectionData | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  try {
    const rows = Reflect.get(value, 'rows');
    if (!Array.isArray(rows)) return null;
    return {
      timezone: resolveEventTimezone(Reflect.get(value, 'timezone')),
      rows: rows.flatMap((row) => {
        const usable = usableProgramDay(row);
        return usable ? [usable] : [];
      }),
    };
  } catch {
    return null;
  }
}

function formatProgramDayDate(row: ProgramDayRow, timezone: string): string {
  const date = new Date(row.date);
  if (row.precision === 'MONTH') {
    const parts = new Intl.DateTimeFormat('en-US', {
      month: 'long',
      timeZone: timezone,
      year: 'numeric',
    }).formatToParts(date);
    const month = parts.find((part) => part.type === 'month')?.value ?? '';
    const year = parts.find((part) => part.type === 'year')?.value ?? '';
    return `${month} ${year}`.trim();
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    month: 'short',
    timeZone: timezone,
    weekday: 'short',
  }).formatToParts(date);
  const weekday = parts.find((part) => part.type === 'weekday')?.value ?? '';
  const day = parts.find((part) => part.type === 'day')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  return `${weekday} ${day} ${month}`.trim();
}

function formatProgramDayMachineDate(
  row: ProgramDayRow,
  timezone: string,
): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    day: '2-digit',
    month: '2-digit',
    timeZone: timezone,
    year: 'numeric',
  }).formatToParts(new Date(row.date));
  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  const day = parts.find((part) => part.type === 'day')?.value ?? '';

  return row.precision === 'MONTH'
    ? `${year}-${month}`
    : `${year}-${month}-${day}`;
}

function ProgramDaysSection({
  copy,
  data,
}: {
  copy: ProgramDaysConfig;
  data: ProgramDaysSectionData;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="bg-space-900 py-24 sm:py-32"
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <p className="text-xs uppercase tracking-widest text-white/45">
          {copy.eyebrow}
        </p>
        <h2
          id={headingId}
          className="mt-3 max-w-4xl text-balance text-4xl font-medium text-white sm:text-6xl"
        >
          {copy.title}
        </h2>

        <ol className="mt-12 grid gap-5 md:grid-cols-2">
          {data.rows.map((row) => (
            <li
              key={row.id}
              className="rounded-[18px] bg-white/[0.04] p-6 sm:p-8"
            >
              <p className="font-medium text-white">
                <time dateTime={formatProgramDayMachineDate(row, data.timezone)}>
                  {formatProgramDayDate(row, data.timezone)}
                </time>
                <span aria-hidden="true"> · </span>
                <span className="sr-only">: </span>
                <span>{row.title}</span>
              </p>
              {row.description && (
                <p className="mt-4 max-w-prose leading-relaxed text-white/60">
                  {row.description}
                </p>
              )}
              {row.location && (
                <p className="mt-3 text-sm text-white/45">{row.location}</p>
              )}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export function renderProgramDays(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const data = readProgramDaysData(ctx.sectionData.programDays);
  if (!data || data.rows.length === 0) return null;

  return (
    <ProgramDaysSection
      copy={parseProgramDaysConfig(config)}
      data={data}
    />
  );
}

interface DatabaseProgramDayRow {
  id: string;
  key: string;
  title: string;
  description: string | null;
  location: string | null;
  date: Date;
  precision: 'DAY' | 'MONTH';
  orderIndex: number;
}

function serializeProgramDay(row: DatabaseProgramDayRow): ProgramDayRow | null {
  if (
    !nonEmptyString(row.id) ||
    !nonEmptyString(row.key) ||
    !nonEmptyString(row.title) ||
    Number.isNaN(row.date.getTime()) ||
    (row.precision !== 'DAY' && row.precision !== 'MONTH') ||
    !Number.isSafeInteger(row.orderIndex)
  ) {
    return null;
  }

  return {
    id: row.id,
    key: row.key,
    title: row.title,
    description: row.description,
    location: row.location,
    date: row.date.toISOString(),
    precision: row.precision,
    orderIndex: row.orderIndex,
  };
}

function databaseErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object' || !('code' in error)) return null;
  const code = Reflect.get(error, 'code');
  return typeof code === 'string' ? code : null;
}

export const loadProgramDaysData: SectionDataLoader = async ({
  featuredEventId,
}) => {
  if (!featuredEventId) return {};

  try {
    // This stays inside the loader path. The renderer above remains a pure
    // function of its serializable SectionData slice and performs no I/O.
    // EventDay.date is interpreted in Event.timezone, never the writer host TZ;
    // writers must store an instant that resolves to the intended calendar value.
    const { prisma } = await import('@/lib/db');
    const event = await prisma.event.findUnique({
      where: { id: featuredEventId },
      select: {
        timezone: true,
        eventDays: {
          orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
          select: {
            id: true,
            key: true,
            title: true,
            description: true,
            location: true,
            date: true,
            precision: true,
            orderIndex: true,
          },
        },
      },
    });
    if (!event) return {};

    const rows = event.eventDays.flatMap((row) => {
      const serialized = serializeProgramDay(row);
      return serialized ? [serialized] : [];
    });
    return {
      programDays: {
        timezone: resolveEventTimezone(event.timezone),
        rows,
      },
    };
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === 'P2021' || code === 'P2022') {
      log.warn('program days storage unavailable', { code });
      return {};
    }
    throw error;
  }
};

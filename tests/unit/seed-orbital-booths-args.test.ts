/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { DEV_ENDPOINT, OTHER_DEV_ENDPOINT } from "../fixtures/operator-identifiers.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DISPOSABLE_STAMP_HINT,
  disposableStampTarget,
} from '@/lib/disposable-database-stamp';
import {
  eventSlugFromArgv,
  runSeedOrbitalBooths,
  type RunSeedOrbitalBoothsOptions,
} from '../../scripts/seed-orbital-booths';

vi.mock('@/lib/prisma-factory', () => ({
  createPrismaClient: () => {
    throw new Error('real Prisma client must not be constructed');
  },
}));

describe('eventSlugFromArgv', () => {
  it('throws when the slug is missing', () => {
    expect(() => eventSlugFromArgv([])).toThrow(/--event-slug is not configured/);
  });

  it('throws when the slug is blank', () => {
    expect(() => eventSlugFromArgv(['--event-slug='])).toThrow(
      /--event-slug is not configured/
    );
    expect(() => eventSlugFromArgv(['--event-slug=   '])).toThrow(
      /--event-slug is not configured/
    );
  });

  it('throws on a display name or a path', () => {
    expect(() => eventSlugFromArgv(['--event-slug=Example Conf'])).toThrow(
      /--event-slug is not configured/
    );
    expect(() => eventSlugFromArgv(['--event-slug=../x'])).toThrow(
      /--event-slug is not configured/
    );
  });

  it('accepts a lowercase slug', () => {
    expect(eventSlugFromArgv(['--venue-name=Example Hall', '--event-slug=example-conf-2027'])).toBe(
      'example-conf-2027'
    );
  });
});

/** Unlisted dev branch: the strict guard refuses it; a matching stamp can open it. */
const DEV_URL =
  `postgresql://u:p@${DEV_ENDPOINT}-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require`;
const OTHER_DEV_URL =
  `postgresql://u:p@${OTHER_DEV_ENDPOINT}-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require`;
/** Not protected until PROTECTED_DATABASE_HOSTS names it. */
const PROTECTED_URL =
  'postgresql://u:p@db.acme-events.example:5432/conferenceos?sslmode=require';
/** Proven-safe local host. The strict guard allows it without a stamp. */
const LOCAL_URL = 'postgresql://postgres@localhost:5433/cos';
const AMBIGUOUS_URL =
  `postgresql://u:p@${DEV_ENDPOINT}.us-east-2.aws.neon.tech/db?host=${OTHER_DEV_ENDPOINT}.us-east-2.aws.neon.tech`;
const HOSTADDR_URL = `${DEV_URL}&hostaddr=203.0.113.42`;
const NULL_TARGET_URL =
  `postgresql://u:p@${DEV_ENDPOINT}-pooler.us-east-2.aws.neon.tech`;

/**
 * Tuple a stamp row would hold for PROTECTED_URL if that host were eligible.
 * The protected-host test plants this on the fake and proves the factory is
 * never asked to read it.
 */
const PROTECTED_LOOKALIKE_TARGET = JSON.stringify([
  'db.acme-events.example',
  5432,
  'conferenceos',
  [],
]);

const PROCEEDING =
  'Proceeding: this database is stamped disposable ' +
  '(check with `npm run db:stamp-disposable -- --status`).';

const EVENT = { id: 'evt-1', name: 'Example Conf', venueId: 'venue-1' };
const VENUE = { id: 'venue-1', name: 'Orbital Assembly Hall' };

type HarnessOptions = {
  stampTarget?: string | null;
  stampThrows?: boolean;
  event?: { id: string; name: string; venueId: string | null } | null;
  venue?: { id: string; name: string } | null;
  eventThrows?: Error;
  conflictBooth?: string;
  foreignBooth?: boolean;
  layoutCreateError?: Error;
};

function makeHarness(options: HarnessOptions = {}) {
  const calls = {
    disconnects: 0,
    stampReads: 0,
    eventReads: 0,
    venueReads: 0,
    layoutCreates: 0,
    venueBoothCreates: 0,
    boothSpaceCreates: 0,
    boothSpaceUpdates: 0,
  };

  const client = {
    $disconnect: async () => {
      calls.disconnects += 1;
    },
    event: {
      findUnique: async () => {
        calls.eventReads += 1;
        if (options.eventThrows) throw options.eventThrows;
        if (options.event === undefined) return EVENT;
        return options.event;
      },
    },
    venue: {
      findUnique: async () => {
        calls.venueReads += 1;
        if (options.venue === undefined) return VENUE;
        return options.venue;
      },
    },
    venueBoothLayout: {
      findFirst: async (args: { where: { name: string } }) => {
        if (!options.foreignBooth) return null;
        return { id: 'layout-existing', name: args.where.name };
      },
      create: async (args: { data: { name: string } }) => {
        if (options.layoutCreateError) throw options.layoutCreateError;
        calls.layoutCreates += 1;
        return { id: `layout-${calls.layoutCreates}`, name: args.data.name };
      },
    },
    venueBooth: {
      findMany: async () => (options.foreignBooth ? [{ boothNumber: 'B-101' }] : []),
      findUnique: async () => null,
      create: async () => {
        calls.venueBoothCreates += 1;
        return { id: `vb-${calls.venueBoothCreates}`, archived: false, geometry: null };
      },
      update: async () => ({ id: 'vb-updated', archived: true, geometry: null }),
    },
    boothSpace: {
      findUnique: async (args: {
        where: { eventId_boothNumber: { boothNumber: string } };
      }) => {
        if (args.where.eventId_boothNumber.boothNumber !== options.conflictBooth) return null;
        return {
          id: 'space-205',
          status: 'ASSIGNED',
          geometry: null,
          eventSponsorId: 'es_sponsor_1',
        };
      },
      create: async () => {
        calls.boothSpaceCreates += 1;
        return { id: `space-${calls.boothSpaceCreates}` };
      },
      update: async () => {
        calls.boothSpaceUpdates += 1;
        return { id: 'space-updated' };
      },
      updateMany: async () => ({ count: 1 }),
    },
    disposableDatabaseStamp: {
      findUnique: async () => {
        calls.stampReads += 1;
        if (options.stampThrows) throw new Error('stamp table missing');
        if (!options.stampTarget) return null;
        return {
          target: options.stampTarget,
          stampedBy: 'test',
          createdAt: new Date(0),
        };
      },
    },
  };

  const factory = vi.fn(() => client);
  return { factory, calls };
}

async function execute(
  harness: ReturnType<typeof makeHarness>,
  input: {
    url?: string;
    apply?: boolean;
    iKnow?: boolean;
    seedForce?: string;
    argv?: string[];
  },
) {
  const logs: string[] = [];
  const errors: string[] = [];
  const env: Record<string, string | undefined> = {};
  if (input.url !== undefined) env.DATABASE_URL = input.url;
  if (input.seedForce !== undefined) env.SEED_FORCE = input.seedForce;
  const argv = input.argv ?? [
    '--event-slug=example-conf',
    ...(input.apply ? ['--apply'] : []),
    ...(input.iKnow ? ['--i-know-this-is-production'] : []),
  ];
  const code = await runSeedOrbitalBooths({
    argv,
    env,
    createPrisma: harness.factory as unknown as NonNullable<
      RunSeedOrbitalBoothsOptions['createPrisma']
    >,
    log: (message) => logs.push(message),
    error: (message) => errors.push(message),
  });
  return {
    code,
    logs: logs.join('\n'),
    errors: errors.join('\n'),
    calls: harness.calls,
    factory: harness.factory,
  };
}

beforeEach(() => {
  vi.stubEnv('PROTECTED_DATABASE_HOSTS', '');
  delete process.env.SEED_FORCE;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('seed-orbital-booths disposable stamp (#293)', () => {
  it('lets --apply write the CSV inventory when the stamp target matches', async () => {
    const target = disposableStampTarget(DEV_URL);
    expect(target).not.toBeNull();
    const result = await execute(makeHarness({ stampTarget: target }), {
      url: DEV_URL,
      apply: true,
    });

    expect(result.errors).not.toContain('Refusing to --apply');
    expect(result.code).toBe(0);
    expect(result.logs).toContain(PROCEEDING);
    expect(result.logs).toContain('Parsed 16 booths');
    expect(result.logs).toContain('✅ Done.');
    expect(result.calls.layoutCreates).toBe(2);
    expect(result.calls.venueBoothCreates).toBe(16);
    expect(result.calls.boothSpaceCreates).toBe(16);
    expect(result.calls.eventReads).toBe(1);
    expect(result.calls.venueReads).toBe(1);
    expect(result.calls.stampReads).toBe(1);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it('refuses a protected host before asking the factory, even with a matching-looking stamp', async () => {
    vi.stubEnv('PROTECTED_DATABASE_HOSTS', 'db.acme-events.example');
    expect(disposableStampTarget(PROTECTED_URL)).toBeNull();
    const result = await execute(makeHarness({ stampTarget: PROTECTED_LOOKALIKE_TARGET }), {
      url: PROTECTED_URL,
      apply: true,
    });

    expect(result.code).toBe(1);
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.eventReads).toBe(0);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.calls.disconnects).toBe(0);
    expect(result.errors).toContain('Refusing to --apply');
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.logs).not.toContain(PROCEEDING);
  });

  it.each([
    ['malformed', 'not a url'],
    ['whitespace', '   '],
    ['ambiguous', AMBIGUOUS_URL],
    ['hostaddr', HOSTADDR_URL],
    ['null-target', NULL_TARGET_URL],
  ])('refuses a %s --apply target before the factory', async (_label, url) => {
    expect(disposableStampTarget(url)).toBeNull();
    const result = await execute(makeHarness({ stampTarget: PROTECTED_LOOKALIKE_TARGET }), {
      url,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.calls.disconnects).toBe(0);
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.logs).not.toContain(PROCEEDING);
  });

  it('refuses an eligible dev host when the stamp is missing', async () => {
    expect(disposableStampTarget(DEV_URL)).not.toBeNull();
    const result = await execute(makeHarness({ stampTarget: null }), {
      url: DEV_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.calls.eventReads).toBe(0);
    expect(result.errors).toContain('Refusing to --apply');
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.logs).not.toContain(PROCEEDING);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.stampReads).toBe(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it('refuses an eligible dev host when the stamp names another target', async () => {
    const copied = disposableStampTarget(OTHER_DEV_URL);
    expect(copied).not.toBeNull();
    expect(copied).not.toBe(disposableStampTarget(DEV_URL));
    const result = await execute(makeHarness({ stampTarget: copied }), {
      url: DEV_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.stampReads).toBe(1);
    expect(result.calls.disconnects).toBe(1);
    expect(result.logs).not.toContain(PROCEEDING);
  });

  it('refuses an eligible dev host when the stamp cannot be read', async () => {
    const result = await execute(makeHarness({ stampThrows: true }), {
      url: DEV_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.stampReads).toBe(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it('does not consult the stamp on a dry run', async () => {
    const result = await execute(makeHarness({ stampTarget: null }), {
      url: DEV_URL,
      apply: false,
    });
    expect(result.code).toBe(0);
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.calls.venueBoothCreates).toBe(0);
    expect(result.calls.boothSpaceCreates).toBe(0);
    expect(result.calls.eventReads).toBe(1);
    expect(result.logs).toContain('Dry run only');
    expect(result.logs).toContain('Would create');
    expect(result.logs).not.toContain(PROCEEDING);
    expect(result.errors).not.toContain(DISPOSABLE_STAMP_HINT);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it('keeps --i-know-this-is-production as the explicit bypass and does not read a stamp', async () => {
    vi.stubEnv('PROTECTED_DATABASE_HOSTS', 'db.acme-events.example');
    const result = await execute(makeHarness({ stampTarget: null }), {
      url: PROTECTED_URL,
      apply: true,
      iKnow: true,
    });
    expect(result.code).toBe(0);
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.layoutCreates).toBe(2);
    expect(result.calls.venueBoothCreates).toBe(16);
    expect(result.calls.boothSpaceCreates).toBe(16);
    expect(result.logs).not.toContain(PROCEEDING);
    expect(result.errors).not.toContain(DISPOSABLE_STAMP_HINT);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it('does not treat SEED_FORCE=1 as a way past a protected host', async () => {
    vi.stubEnv('PROTECTED_DATABASE_HOSTS', 'db.acme-events.example');
    const result = await execute(makeHarness({ stampTarget: PROTECTED_LOOKALIKE_TARGET }), {
      url: PROTECTED_URL,
      apply: true,
      seedForce: '1',
    });
    expect(result.code).toBe(1);
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.errors).toContain('Refusing to --apply');
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
  });

  it('does not let SEED_FORCE=1 skip the stamp on an eligible host', async () => {
    const result = await execute(makeHarness({ stampTarget: null }), {
      url: DEV_URL,
      apply: true,
      seedForce: '1',
    });
    expect(result.code).toBe(1);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.stampReads).toBe(1);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.calls.disconnects).toBe(1);
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.logs).not.toContain(PROCEEDING);
  });

  it('applies to a host the strict guard already allows without reading a stamp', async () => {
    const result = await execute(makeHarness({ stampTarget: null }), {
      url: LOCAL_URL,
      apply: true,
    });
    expect(result.code).toBe(0);
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.layoutCreates).toBe(2);
    expect(result.calls.boothSpaceCreates).toBe(16);
    expect(result.logs).not.toContain(PROCEEDING);
    expect(result.calls.disconnects).toBe(1);
  });

  it('does not consult the stamp when DATABASE_URL is absent', async () => {
    const result = await execute(makeHarness(), { apply: true });
    expect(result.code).toBe(0);
    expect(result.calls.stampReads).toBe(0);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.layoutCreates).toBe(2);
    expect(result.calls.disconnects).toBe(1);
    expect(result.errors).not.toContain(DISPOSABLE_STAMP_HINT);
  });

  it('still refuses a missing event after a matching stamp', async () => {
    const target = disposableStampTarget(DEV_URL);
    const result = await execute(makeHarness({ stampTarget: target, event: null }), {
      url: DEV_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.logs).toContain(PROCEEDING);
    expect(result.calls.stampReads).toBe(1);
    expect(result.calls.eventReads).toBe(1);
    expect(result.calls.venueReads).toBe(0);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.errors).toContain('not found');
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it('still refuses a venue-name mismatch after a matching stamp', async () => {
    const target = disposableStampTarget(DEV_URL);
    const result = await execute(
      makeHarness({
        stampTarget: target,
        venue: { id: 'venue-1', name: 'Other Hall' },
      }),
      { url: DEV_URL, apply: true },
    );
    expect(result.code).toBe(1);
    expect(result.logs).toContain(PROCEEDING);
    expect(result.errors).toContain('Other Hall');
    expect(result.calls.eventReads).toBe(1);
    expect(result.calls.venueReads).toBe(1);
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.calls.disconnects).toBe(1);
  });

  it('still refuses to mix foreign booth numbers after a matching stamp', async () => {
    const target = disposableStampTarget(DEV_URL);
    const result = await execute(makeHarness({ stampTarget: target, foreignBooth: true }), {
      url: DEV_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.logs).toContain(PROCEEDING);
    expect(result.errors).toContain('B-101');
    expect(result.errors).toBe('Refusing CSV layout with foreign booths (including B-101/M-101 bootstrap inventory).');
    expect(result.calls.layoutCreates).toBe(0);
    expect(result.calls.venueBoothCreates).toBe(0);
    expect(result.calls.disconnects).toBe(1);
  });

  it('still reports a sponsor-linked retirement conflict after a matching stamp', async () => {
    const target = disposableStampTarget(DEV_URL);
    const result = await execute(makeHarness({ stampTarget: target, conflictBooth: '205' }), {
      url: DEV_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.logs).toContain(PROCEEDING);
    expect(result.errors).toContain('CONFLICT');
    expect(result.errors).toContain('#205');
    expect(result.calls.layoutCreates).toBe(2);
    expect(result.calls.venueBoothCreates).toBe(16);
    expect(result.calls.boothSpaceCreates).toBe(15);
    expect(result.calls.disconnects).toBe(1);
  });

  it('disconnects the client when a read fails after the stamp allows the run', async () => {
    const target = disposableStampTarget(DEV_URL);
    const harness = makeHarness({
      stampTarget: target,
      eventThrows: new Error('connection reset'),
    });
    await expect(execute(harness, { url: DEV_URL, apply: true })).rejects.toThrow(
      'connection reset',
    );
    expect(harness.calls.eventReads).toBe(1);
    expect(harness.calls.stampReads).toBe(1);
    expect(harness.factory).toHaveBeenCalledTimes(1);
    expect(harness.calls.disconnects).toBe(1);
    expect(harness.calls.layoutCreates).toBe(0);
  });
});

it('normalizes a current-name CSV layout with the wrong display floor once while preserving unrelated data (#541)', async () => {
  const harness = makeHarness();
  const client = harness.factory();
  const layout = { id: 'current-layout', name: 'CSV Comet Plaza', displayOrder: 99, floorPlanUrl: '/operator.svg', notes: 'Operator notes' };
  const before = { ...layout };
  client.venueBoothLayout.findFirst = async ({ where }) => where.name === layout.name ? layout : null;
  const update = vi.fn(async ({ data }) => Object.assign(layout, data));
  Object.assign(client.venueBoothLayout, { update });
  for (let run = 0; run < 2; run++) {
    expect((await execute(harness, { url: LOCAL_URL, apply: true })).code).toBe(0);
    expect(layout).toEqual({ ...before, displayOrder: 0 });
    expect(update).toHaveBeenCalledTimes(1);
  }
});

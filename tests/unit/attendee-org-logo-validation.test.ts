/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type * as PublicAppUrl from '@/lib/public-app-url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  permission: vi.fn(), event: vi.fn(), find: vi.fn(), create: vi.fn(), update: vi.fn(),
  aggregate: vi.fn(), revalidate: vi.fn(), headers: vi.fn(),
}));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: mocks.permission }));
vi.mock('next/headers', () => ({ headers: mocks.headers }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('@/lib/db', () => ({ prisma: {
  event: { findUnique: mocks.event },
  eventAttendeeOrganization: {
    findFirst: mocks.find, create: mocks.create, update: mocks.update, aggregate: mocks.aggregate,
  },
} }));
// Keep environment resolution real and deterministic; never use a developer's origin.
vi.mock('@/lib/public-app-url', async (original) => ({
  ...await original<typeof PublicAppUrl>(),
}));
import { createAttendeeOrganization as createAttendeeOrganizationForForm, updateAttendeeOrganization as updateAttendeeOrganizationForForm } from '@/app/(admin)/organizer/events/[slug]/settings/actions/attendee-orgs';

// Preserve the existing DTO/write assertions while exercising the single public pair.
async function createAttendeeOrganization(...args: Parameters<typeof createAttendeeOrganizationForForm>) {
  const result = await createAttendeeOrganizationForForm(...args);
  if (!result.success) throw new Error(result.error);
  return result.organization;
}
async function updateAttendeeOrganization(...args: Parameters<typeof updateAttendeeOrganizationForForm>) {
  const result = await updateAttendeeOrganizationForForm(...args);
  if (!result.success) throw new Error(result.error);
  return result.organization;
}

const original = { id: 'org-1', name: 'Before', logoUrl: 'https://legacy.example.org/logo.png', displayOrder: 2 };
const accepted: Array<[string | null, string | null]> = [
  [null, null], ['', null], ['  \n ', null],
  [' /org-marks/acme.svg?theme=dark#mark ', '/org-marks/acme.svg?theme=dark#mark'],
  ['/uploads/logo.png', '/uploads/logo.png'],
  ['/ORG-MARKS/acme.svg', '/ORG-MARKS/acme.svg'],
  ['/org-marks/.svg', '/org-marks/.svg'],
  ['/org-marks/sub/acme.svg', '/org-marks/sub/acme.svg'],
  ['/prefix/org-marks/acme.svg', '/prefix/org-marks/acme.svg'],
  ['https://install.example.org/logo.png?q=1#x', '/logo.png?q=1#x'],
  ['https://INSTALL.EXAMPLE.ORG:443/logo.png', '/logo.png'],
  ['https://event.example.org/logo.png?q=1#x', '/logo.png?q=1#x'],
  ['https://EVENT.EXAMPLE.ORG./logo.png', '/logo.png'],
  [' https://images.unsplash.com/logo.png?x=1#y ', 'https://images.unsplash.com/logo.png?x=1#y'],
  ['https://remote.example.org/logo.png', 'https://remote.example.org/logo.png'],
  ['https://a.b.ufs.sh/logo.png', 'https://a.b.ufs.sh/logo.png'],
  ['https://images.unsplash.com//logo.png?x=1#y', 'https://images.unsplash.com//logo.png?x=1#y'],
  ['https://remote.example.org//logo.png', 'https://remote.example.org//logo.png'],
  ['https://a.b.ufs.sh//logo.png', 'https://a.b.ufs.sh//logo.png'],
];
const rejected = [
  '/org-marks/ACME.SVG', '/org-marks/acme.svg/extra',
  'https://staging.example.org:8443/org-marks/acme.svg?q=1#x',
  'https://event.example.org:8443/logo.png',
  '//other.example.org/logo.png', 'https://event.example.org//other.example.org/logo.png',
  'https://arbitrary.example.net//logo.png', 'https://images.unsplash.com.evil.test//logo.png',
  'https://images.unsplash.com:8443//logo.png', 'http://images.unsplash.com//logo.png',
  'https://user:pass@images.unsplash.com//logo.png',
  ...['localhost', 'x.local', 'x.internal', 'home.arpa', '127.0.0.1', '[::1]']
    .map(host => `https://${host}//logo.png`),
  'https://staging.example.org/logo.png', 'https://arbitrary.example.net/logo.png',
  'https://install.example.org.evil.test/logo.png', 'https://install.example.org:8443/logo.png',
  'https://other-event.example.org/logo.png', 'https://event.example.org.evil.test/logo.png',
  'https://ufs.sh/logo.png', 'https://a.ufs.sh.evil.test/logo.png',
  'https://remote.example.org:8443/logo.png', 'https://images.unsplash.com:8443/logo.png',
  'http://images.unsplash.com/logo.png', 'http://install.example.org/logo.png',
  'http://staging.example.org/org-marks/acme.svg',
  'https://user:pass@images.unsplash.com/logo.png',
  'https://user@staging.example.org/org-marks/acme.svg',
  '//images.unsplash.com/org-marks/acme.svg', '/\\images.unsplash.com/org-marks/acme.svg',
  'https://images.unsplash.com\\logo.png', 'https://images.unsplash.com/a\nb.png',
  'not a url', 'https:images.unsplash.com/logo.png', 'https:///images.unsplash.com/logo.png',
  'data:image/png;base64,AAAA', 'blob:https://images.unsplash.com/logo',


  'https://staging.example.org/org-marks/sub/acme.svg',
  'https://staging.example.org/ORG-MARKS/acme.svg', 'https://install.example.org//other.example.org/logo.png',
  ...['localhost', 'x.localhost', 'x.local', 'x.internal', 'home.arpa', 'x.home.arpa',
    '127.0.0.1', '10.0.0.1', '[::1]', '[2001:db8::1]', '2130706433', '0x7f000001', '123.456', 'intranet']
    .flatMap(host => [`https://${host}/logo.png`, `https://${host}/org-marks/acme.svg`]),
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
  mocks.headers.mockResolvedValue(new Headers({ host: 'event.example.org', 'x-csp-request-origin': 'https://event.example.org' }));
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://INSTALL.example.org:443/');
  vi.stubEnv('IMAGE_REMOTE_HOSTS', 'remote.example.org,localhost,x.local,x.internal,home.arpa,123.456');
  mocks.event.mockResolvedValue({ id: 'evt-1', slug: 'conference', customDomain: ' HTTPS://Event.Example.Org./path ' });
  mocks.find.mockResolvedValue({ ...original });
  mocks.aggregate.mockResolvedValue({ _max: { displayOrder: 2 } });
  mocks.create.mockImplementation(async ({ data }) => ({ id: 'org-2', ...data }));
  mocks.update.mockImplementation(async ({ data }) => ({ ...original, ...data }));
});
afterEach(() => vi.unstubAllEnvs());

for (const mode of ['create', 'update'] as const) {
  describe(`${mode} attendee logo`, () => {
    const save = (logoUrl: string | null) => mode === 'create'
      ? createAttendeeOrganization('evt-1', { name: 'After', logoUrl })
      : updateAttendeeOrganization('evt-1', 'org-1', { name: 'After', logoUrl });
    it.each(accepted)('persists %s as %s', async (input, expected) => {
      const result = await save(input);
      expect(result.logoUrl).toBe(expected);
      const write = mode === 'create' ? mocks.create : mocks.update;
      expect(write).toHaveBeenCalledExactlyOnceWith(mode === 'create'
        ? { data: { eventId: 'evt-1', name: 'After', logoUrl: expected, displayOrder: 3 } }
        : { where: { id: 'org-1' }, data: { name: 'After', logoUrl: expected } });
      expect(mocks.event).toHaveBeenCalledExactlyOnceWith({
        where: { id: 'evt-1' }, select: { id: true, slug: true, customDomain: true },
      });
    });
    it.each(rejected)('rejects %s before every write', async (input) => {
      await expect(save(input)).rejects.toThrow();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.revalidate).not.toHaveBeenCalled();
      expect((await mocks.find()).logoUrl).toBe(original.logoUrl);
    });
    it('names the rejected host with the exact validation message', async () => {
      await expect(save('https://staging.example.org/logo.png')).rejects.toThrow(
        'Organization logo URL host "staging.example.org" is not allowed by this site’s image policy.'
      );
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    });
    it('compares the effective install port and preserves query and fragment', async () => {
      vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://install.example.org:8443/');
      expect((await save('https://install.example.org:8443/logo.png?q=1#x')).logoUrl).toBe('/logo.png?q=1#x');
      await expect(save('https://install.example.org/logo.png')).rejects.toThrow('install.example.org');
    });
  });
}

it.each([undefined, original.logoUrl, `  ${original.logoUrl}  `])('omitted or unchanged legacy %s omits the logo column', async (logoUrl) => {
  const result = await updateAttendeeOrganization('evt-1', 'org-1', { name: 'After', ...(logoUrl === undefined ? {} : { logoUrl }) });
  expect(result).toEqual({ ...original, name: 'After' });
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 'org-1' }, data: { name: 'After' } });
});
it.each(['http://localhost/old.png', '/old-relative.png', 'https://install.example.org/old.png'])('does not rewrite or validate exactly unchanged %s', async (logoUrl) => {
  mocks.find.mockResolvedValue({ ...original, logoUrl });
  await updateAttendeeOrganization('evt-1', 'org-1', { name: 'After', logoUrl });
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 'org-1' }, data: { name: 'After' } });
});
it('does not trust a stored domain without current request evidence', async () => {
  mocks.headers.mockResolvedValue(new Headers());
  mocks.event.mockResolvedValue({ id: 'evt-1', slug: 'conference', customDomain: null });
  await expect(createAttendeeOrganization('evt-1', { name: 'After', logoUrl: 'https://event.example.org/logo.png' })).rejects.toThrow('event.example.org');
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each([
  ['https://install.example.org/' + 'é'.repeat(400), 'Organization logo URL must be 2,048 characters or fewer after normalization.'],
  ['https://images.unsplash.com/' + 'é'.repeat(400), 'Organization logo URL must be 2,048 characters or fewer after normalization.'],
  ['x'.repeat(2049), 'Organization logo URL must be 2,048 characters or fewer.'],
  ['https://images.unsplash.com/a\nb.png', 'Organization logo URL cannot contain whitespace, backslashes or control characters.'],
  ['not a url', 'Organization logo URL cannot contain whitespace, backslashes or control characters.'],
  ['http://images.unsplash.com/logo.png', 'Organization logo URL must be a valid HTTPS address or a safe site path starting with one slash.'],
  ['https://user@images.unsplash.com/logo.png', 'Organization logo URL cannot contain credentials.'],
  ['https://install.example.org//other.example.org/logo.png', 'Organization logo URL must use a root-relative path with one leading slash.'],
])('pins the complete validation message for %s', async (logoUrl, message) => {
  await expect(createAttendeeOrganization('evt-1', { name: 'After', logoUrl })).rejects.toThrow(message);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});

it('parses the once-trimmed submitted absolute URL exactly once', async () => {
  const input = 'https://images.unsplash.com/parse-once.png';
  const parsed = vi.fn();
  const NativeURL = globalThis.URL;
  class CountingURL extends NativeURL {
    constructor(value: string | URL, base?: string | URL) {
      super(value, base);
      parsed(value);
    }
  }
  vi.stubGlobal('URL', CountingURL);
  try {
    await createAttendeeOrganization('evt-1', { name: 'After', logoUrl: `  ${input}  ` });
    expect(parsed.mock.calls.filter(([value]) => value === input)).toHaveLength(1);
    parsed.mockClear();
    await updateAttendeeOrganization('evt-1', 'org-1', { name: 'After', logoUrl: `  ${input}  ` });
    expect(parsed.mock.calls.filter(([value]) => value === input)).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

for (const mode of ['create', 'update'] as const) {
  describe(`${mode} form action transport`, () => {
    const save = (logoUrl: string) => mode === 'create'
      ? createAttendeeOrganizationForForm('evt-1', { name: 'After', logoUrl })
      : updateAttendeeOrganizationForForm('evt-1', 'org-1', { name: 'After', logoUrl });
    it('returns the exact host error as serializable data without writing', async () => {
      const result = await save('https://staging.example.org/logo.png');
      expect(JSON.parse(JSON.stringify(result))).toEqual({
        success: false, code: 'ERR_API_001',
      field: 'logo',
        error: 'Organization logo URL host "staging.example.org" is not allowed by this site’s image policy.',
      });
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.revalidate).not.toHaveBeenCalled();
    });
    it('returns the saved DTO on success', async () => {
      const result = await save('/org-marks/acme.svg');
      expect(result).toEqual({ success: true, organization: {
        id: mode === 'create' ? 'org-2' : 'org-1', name: 'After',
        logoUrl: '/org-marks/acme.svg', displayOrder: mode === 'create' ? 3 : 2,
      } });
    });
    it('keeps unexpected failures out of the validation envelope', async () => {
      mocks.event.mockRejectedValueOnce(new Error('Unexpected database failure'));
      await expect(save('/org-marks/acme.svg')).rejects.toThrow('Internal server error');
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    });
    it('authorizes before reading or writing', async () => {
      mocks.permission.mockRejectedValueOnce(new Error('Forbidden'));
      await expect(save('/org-marks/acme.svg')).rejects.toThrow('Forbidden');
      expect(mocks.event).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    });
  });
}

for (const mode of ['create', 'update'] as const) {
  for (const transport of ['direct', 'form'] as const) {
    const save = (name = 'After', logoUrl = '/org-marks/acme.svg') => mode === 'create'
      ? (transport === 'form' ? createAttendeeOrganizationForForm : createAttendeeOrganization)('evt-1', { name, logoUrl })
      : (transport === 'form' ? updateAttendeeOrganizationForForm : updateAttendeeOrganization)('evt-1', 'org-1', { name, logoUrl });
    it(`${mode} ${transport} authorizes exactly once before a successful write`, async () => {
      await save();
      expect(mocks.permission).toHaveBeenCalledExactlyOnceWith('event:manage', { eventId: 'evt-1' });
      expect((mode === 'create' ? mocks.create : mocks.update).mock.calls[0][0].data.logoUrl).toBe('/org-marks/acme.svg');
    });
    it(`${mode} ${transport} denies before all data and request reads`, async () => {
      mocks.permission.mockRejectedValueOnce(new Error('Forbidden'));
      await expect(save()).rejects.toThrow('Forbidden');
      expect(mocks.permission).toHaveBeenCalledTimes(1);
      for (const read of [mocks.event, mocks.find, mocks.headers, mocks.create, mocks.update]) expect(read).not.toHaveBeenCalled();
    });
    it(`${mode} ${transport} uses trusted request origin without accepting a form origin`, async () => {
      mocks.headers.mockResolvedValue(new Headers({ host: 'preview-144.vercel.app', 'x-csp-request-origin': 'https://forged.example.org' }));
      const result = await save('After', 'https://preview-144.vercel.app/brand.png');
      expect(transport === 'form' && 'organization' in result ? result.organization.logoUrl : 'logoUrl' in result && result.logoUrl).toBe('/brand.png');
      const data = { name: 'After', logoUrl: 'https://denied.example.org/logo.png', currentOrigin: 'https://denied.example.org' };
      await expect(createAttendeeOrganization('evt-1', data)).rejects.toThrow('image policy');
    });
    it.each([['', 'Organization name is required.'], ['x'.repeat(201), 'Organization name is too long.']])(`${mode} ${transport} classifies name validation: %s`, async (name, error) => {
      if (transport === 'form') expect(await save(name)).toEqual({ success: false, field: 'name', code: 'ERR_API_001', error });
      else await expect(save(name)).rejects.toThrow(error);
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    });
  }
}

it('rejects a deleted organization without returning a logo error or writing', async () => {
  mocks.find.mockResolvedValue(null);
  await expect(updateAttendeeOrganizationForForm('evt-1', 'org-1', { name: 'After', logoUrl: '/org-marks/acme.svg' })).rejects.toThrow('Not found');
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.headers).not.toHaveBeenCalled();
});

it('exports one create/update endpoint pair with the registry error contract', async () => {
  const actions = await import('@/app/(admin)/organizer/events/[slug]/settings/actions/attendee-orgs');
  expect(Object.keys(actions).filter(key => /^(create|update)Attendee/.test(key)).sort()).toEqual(['createAttendeeOrganization', 'updateAttendeeOrganization']);
  expect(await actions.createAttendeeOrganization('evt-1', { name: '', logoUrl: null })).toEqual({ success: false, field: 'name', code: 'ERR_API_001', error: 'Organization name is required.' });
});

it.each(['create', 'update'] as const)('retains the private cause and generic public output on %s failure', async mode => {
  const cause = new Error('Unexpected database failure');
  mocks.event.mockRejectedValueOnce(cause);
  const error = await (mode === 'create'
    ? createAttendeeOrganizationForForm('evt-1', { name: 'After', logoUrl: null })
    : updateAttendeeOrganizationForForm('evt-1', 'org-1', { name: 'After' })).catch(error => error);
  expect(error.cause).toBe(cause);
  expect(error.toPublicJSON()).toEqual({ code: 'ERR_API_004', error: 'Internal server error' });
  expect(JSON.stringify(error)).not.toContain(cause.message);
});

it.each(['https://forged.example.org', ''])('ignores caller origin metadata %s on excluded action paths', async forged => {
  const { unstable_doesMiddlewareMatch } = await import('next/experimental/testing/server');
  const { config } = await import('@/middleware');
  expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: 'https://install.example.org/organizer/events/conference/settings.png' })).toBe(false);
  mocks.headers.mockResolvedValue(new Headers({ host: 'install.example.org', 'x-csp-request-origin': forged }));
  expect((await createAttendeeOrganization('evt-1', { name: 'After', logoUrl: 'https://install.example.org/logo.png' })).logoUrl).toBe('/logo.png');
  await expect(createAttendeeOrganization('evt-1', { name: 'After', logoUrl: 'https://forged.example.org/logo.png' })).rejects.toThrow('image policy');
  expect(mocks.create).toHaveBeenCalledTimes(1);
  mocks.headers.mockResolvedValue(new Headers({ 'x-csp-request-origin': forged }));
  expect((await createAttendeeOrganization('evt-1', { name: 'After', logoUrl: 'https://install.example.org/logo.png' })).logoUrl).toBe('/logo.png');
});
it('recomputes public origin only from explicitly trusted forwarding', async () => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  mocks.headers.mockResolvedValue(new Headers({ host: 'localhost:3000', 'x-forwarded-host': 'preview-144.vercel.app', 'x-forwarded-proto': 'https', 'x-csp-request-origin': 'https://forged.example.org' }));
  expect((await createAttendeeOrganization('evt-1', { name: 'After', logoUrl: 'https://preview-144.vercel.app/logo.png' })).logoUrl).toBe('/logo.png');
  vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
  await expect(createAttendeeOrganization('evt-1', { name: 'After', logoUrl: 'https://preview-144.vercel.app/logo.png' })).rejects.toThrow('image policy');
});

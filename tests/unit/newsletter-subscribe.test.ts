/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  newsletterSourceForEvent,
  pushEmailToBeehiiv,
  resetSignupFlowRedirectCache,
  resolveBeehiivSubscribeTarget,
  resolveSignupFlowRedirectUrl,
} from '../../src/lib/esp/newsletter-subscribe';

describe('resolveBeehiivSubscribeTarget (#720)', () => {
  it('returns null when API key is missing (graceful degrade)', () => {
    expect(
      resolveBeehiivSubscribeTarget(
        {
          slug: 'ai-space-jam',
          espEnabled: true,
          espProvider: 'BEEHIIV',
          espListId: 'pub_event',
        },
        { BEEHIIV_PUBLICATION_ID: 'pub_env' }
      )
    ).toBeNull();
  });

  it('prefers the event espListId when ESP is enabled for Beehiiv', () => {
    expect(
      resolveBeehiivSubscribeTarget(
        {
          slug: 'ai-space-jam',
          espEnabled: true,
          espProvider: 'BEEHIIV',
          espListId: 'pub_event',
        },
        {
          BEEHIIV_API_KEY: 'key',
          BEEHIIV_PUBLICATION_ID: 'pub_env',
        }
      )
    ).toEqual({ publicationId: 'pub_event', fromEvent: true });
  });

  it('falls back to env publication when event ESP is off or incomplete', () => {
    expect(
      resolveBeehiivSubscribeTarget(
        {
          slug: 'ai-space-jam',
          espEnabled: false,
          espProvider: 'BEEHIIV',
          espListId: 'pub_event',
        },
        {
          BEEHIIV_API_KEY: 'key',
          BEEHIIV_PUBLICATION_ID: 'pub_env',
        }
      )
    ).toEqual({ publicationId: 'pub_env', fromEvent: false });

    expect(
      resolveBeehiivSubscribeTarget(null, {
        BEEHIIV_API_KEY: 'key',
        BEEHIIV_PUBLICATION_ID: 'pub_env',
      })
    ).toEqual({ publicationId: 'pub_env', fromEvent: false });
  });

  it('returns null when key is set but no publication can be resolved', () => {
    expect(
      resolveBeehiivSubscribeTarget(
        {
          slug: 'ai-space-jam',
          espEnabled: true,
          espProvider: 'MAILCHIMP',
          espListId: 'list_mc',
        },
        { BEEHIIV_API_KEY: 'key' }
      )
    ).toBeNull();
  });
});

describe('pushEmailToBeehiiv (#720)', () => {
  it('adds a new contact when Beehiiv has no match', async () => {
    const getContact = vi.fn().mockResolvedValue(null);
    const addContact = vi.fn().mockResolvedValue({
      externalId: 'sub_1',
      email: 'ada@example.com',
      status: 'active',
    });
    const applyTag = vi.fn();

    const result = await pushEmailToBeehiiv({
      email: 'ada@example.com',
      eventSlug: 'ai-space-jam',
      publicationId: 'pub_1',
      tags: ['event:ai-space-jam'],
      createProvider: () =>
        ({
          getContact,
          addContact,
          applyTag,
        }) as never,
    });

    expect(result).toEqual({
      ok: true,
      externalId: 'sub_1',
      status: 'active',
      active: true,
    });
    expect(addContact).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'ada@example.com',
        eventSlug: 'ai-space-jam',
        tags: ['event:ai-space-jam'],
      })
    );
    expect(applyTag).not.toHaveBeenCalled();
  });

  it('reuses an existing contact and applies tags best-effort', async () => {
    const getContact = vi.fn().mockResolvedValue({
      externalId: 'sub_existing',
      email: 'ada@example.com',
      status: 'active',
      tags: [],
      customFields: {},
    });
    const addContact = vi.fn();
    const applyTag = vi.fn().mockResolvedValue(undefined);

    const result = await pushEmailToBeehiiv({
      email: 'ada@example.com',
      publicationId: 'pub_1',
      tags: ['stay-in-the-loop'],
      createProvider: () =>
        ({
          getContact,
          addContact,
          applyTag,
        }) as never,
    });

    expect(result).toEqual({
      ok: true,
      externalId: 'sub_existing',
      status: 'active',
      active: true,
    });
    expect(addContact).not.toHaveBeenCalled();
    expect(applyTag).toHaveBeenCalledWith('sub_existing', 'stay-in-the-loop');
  });

  it('returns skipped when publication id is empty', async () => {
    const result = await pushEmailToBeehiiv({
      email: 'ada@example.com',
      publicationId: '   ',
    });
    expect(result).toEqual({
      ok: false,
      error: 'Beehiiv publication not configured',
      skipped: true,
    });
  });

  it('surfaces validating status and forwards a bounded timeout', async () => {
    const getContact = vi.fn().mockResolvedValue(null);
    const addContact = vi.fn().mockResolvedValue({
      externalId: 'sub_pending',
      email: 'ada@example.com',
      status: 'validating',
    });
    const createProvider = vi.fn(() => ({ getContact, addContact }) as never);

    const result = await pushEmailToBeehiiv({
      email: 'ada@example.com',
      publicationId: 'pub_1',
      timeoutMs: 3_000,
      createProvider,
    });

    expect(createProvider).toHaveBeenCalledWith('pub_1', 3_000);
    expect(result).toEqual({
      ok: true,
      externalId: 'sub_pending',
      status: 'validating',
      active: false,
    });
  });

  it('returns failure without throwing when provider errors', async () => {
    const result = await pushEmailToBeehiiv({
      email: 'ada@example.com',
      publicationId: 'pub_1',
      createProvider: () => {
        throw new Error('BEEHIIV_API_KEY missing');
      },
    });
    expect(result).toEqual({
      ok: false,
      error: 'BEEHIIV_API_KEY missing',
    });
  });
});

describe('newsletterSourceForEvent', () => {
  it('encodes event slug in the local source tag', () => {
    expect(newsletterSourceForEvent('ai-space-jam')).toBe('event:ai-space-jam');
  });
});

describe('resolveSignupFlowRedirectUrl (#79)', () => {
  beforeEach(() => {
    resetSignupFlowRedirectCache();
  });

  it('returns the flow entryUrl when the flow exists and its URL passes SSRF/open-redirect hardening', async () => {
    const listSignupFlows = vi.fn().mockResolvedValue([
      { id: 'flow_1', name: 'Recs', isDefault: true, entryUrl: 'https://news.example.com/?modal=recs' },
    ]);

    const result = await resolveSignupFlowRedirectUrl({
      publicationId: 'pub_1',
      signupFlowId: 'flow_1',
      createProvider: () => ({ listSignupFlows }) as never,
    });

    expect(result).toBe('https://news.example.com/?modal=recs');
  });

  it('returns null when the requested flow id is no longer in the live list', async () => {
    const listSignupFlows = vi.fn().mockResolvedValue([
      { id: 'flow_other', name: 'Other', isDefault: false, entryUrl: 'https://news.example.com/other' },
    ]);

    const result = await resolveSignupFlowRedirectUrl({
      publicationId: 'pub_1',
      signupFlowId: 'flow_deleted',
      createProvider: () => ({ listSignupFlows }) as never,
    });

    expect(result).toBeNull();
  });

  it('returns null when the flow has no entryUrl', async () => {
    const listSignupFlows = vi.fn().mockResolvedValue([
      { id: 'flow_1', name: 'No steps', isDefault: false, entryUrl: null },
    ]);

    const result = await resolveSignupFlowRedirectUrl({
      publicationId: 'pub_1',
      signupFlowId: 'flow_1',
      createProvider: () => ({ listSignupFlows }) as never,
    });

    expect(result).toBeNull();
  });

  it('returns null (never throws) when the entryUrl fails public-hostname validation — e.g. an internal target', async () => {
    const listSignupFlows = vi.fn().mockResolvedValue([
      { id: 'flow_1', name: 'Bad', isDefault: false, entryUrl: 'https://169.254.169.254/latest/meta-data' },
    ]);

    const result = await resolveSignupFlowRedirectUrl({
      publicationId: 'pub_1',
      signupFlowId: 'flow_1',
      createProvider: () => ({ listSignupFlows }) as never,
    });

    expect(result).toBeNull();
  });

  it('returns null (never throws) when the live API call itself fails', async () => {
    const result = await resolveSignupFlowRedirectUrl({
      publicationId: 'pub_1',
      signupFlowId: 'flow_1',
      createProvider: () => {
        throw new Error('BEEHIIV_API_KEY missing');
      },
    });

    expect(result).toBeNull();
  });

  it('memoizes a resolved URL so a burst of subscribes shares one Beehiiv round trip', async () => {
    const listSignupFlows = vi.fn().mockResolvedValue([
      { id: 'flow_1', name: 'Recs', isDefault: true, entryUrl: 'https://news.example.com/recs' },
    ]);
    const params = {
      publicationId: 'pub_1',
      signupFlowId: 'flow_1',
      createProvider: () => ({ listSignupFlows }) as never,
    };

    await resolveSignupFlowRedirectUrl(params);
    const second = await resolveSignupFlowRedirectUrl(params);

    expect(second).toBe('https://news.example.com/recs');
    expect(listSignupFlows).toHaveBeenCalledTimes(1);
  });

  it('dedupes concurrent lookups — a burst arriving before the first call resolves shares one round trip', async () => {
    let releaseFlows: (flows: unknown[]) => void = () => {};
    const listSignupFlows = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseFlows = resolve as (flows: unknown[]) => void;
        }),
    );
    const params = {
      publicationId: 'pub_1',
      signupFlowId: 'flow_1',
      createProvider: () => ({ listSignupFlows }) as never,
    };

    const burst = [
      resolveSignupFlowRedirectUrl(params),
      resolveSignupFlowRedirectUrl(params),
      resolveSignupFlowRedirectUrl(params),
    ];
    releaseFlows([
      { id: 'flow_1', name: 'Recs', isDefault: true, entryUrl: 'https://news.example.com/recs' },
    ]);

    expect(await Promise.all(burst)).toEqual([
      'https://news.example.com/recs',
      'https://news.example.com/recs',
      'https://news.example.com/recs',
    ]);
    expect(listSignupFlows).toHaveBeenCalledTimes(1);
  });

  it('does not memoize a failure — the next subscribe retries instead of inheriting one bad minute', async () => {
    const listSignupFlows = vi
      .fn()
      .mockRejectedValueOnce(new Error('Beehiiv API timeout after 2500ms: GET /publications/pub_1/signup_flows'))
      .mockResolvedValue([
        { id: 'flow_1', name: 'Recs', isDefault: true, entryUrl: 'https://news.example.com/recs' },
      ]);
    const params = {
      publicationId: 'pub_1',
      signupFlowId: 'flow_1',
      createProvider: () => ({ listSignupFlows }) as never,
    };

    expect(await resolveSignupFlowRedirectUrl(params)).toBeNull();
    expect(await resolveSignupFlowRedirectUrl(params)).toBe(
      'https://news.example.com/recs'
    );
    expect(listSignupFlows).toHaveBeenCalledTimes(2);
  });
});

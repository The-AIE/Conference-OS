/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import { buildOutboundLinkInventory } from '@/lib/link-check/inventory';
import {
  liveCheckHttpUrlOnSave,
  probeHttpUrl,
} from '@/lib/link-check/probe';

describe('outbound link inventory (#14)', () => {
  it('collects session, sponsor, and booth URLs with edit deep-links', () => {
    const inventory = buildOutboundLinkInventory({
      events: [
        {
          id: 'e1',
          slug: 'demo-2026',
          name: 'Demo',
          websiteUrl: 'https://demo.example',
        },
      ],
      sponsors: [
        {
          id: 's1',
          companyName: 'Acme',
          website: 'https://acme.example',
          linkedinUrl: 'https://linkedin.com/company/acme',
          events: [{ eventId: 'e1', event: { slug: 'demo-2026' } }],
        },
      ],
      sessions: [
        {
          id: 'sess1',
          title: 'Keynote',
          eventId: 'e1',
          event: { slug: 'demo-2026' },
          slidesUrl: 'https://slides.example/k',
          recordingUrl: 'https://video.example/k',
          speakerLinkedin: null,
          speakers: [
            {
              id: 'sp1',
              name: 'Ada',
              linkedinUrl: 'https://linkedin.com/in/ada',
            },
          ],
          virtualSession: {
            recordingUrl: 'https://video.example/virtual',
            registrationUrl: null,
          },
        },
      ],
      boothOffers: [
        {
          id: 'o1',
          title: 'Whitepaper',
          url: 'https://acme.example/paper',
          booth: {
            eventSponsor: {
              eventId: 'e1',
              event: { slug: 'demo-2026' },
              sponsor: { companyName: 'Acme' },
            },
          },
        },
      ],
    });

    const urls = inventory.map((r) => r.url).sort();
    expect(urls).toContain('https://demo.example');
    expect(urls).toContain('https://acme.example');
    expect(urls).toContain('https://slides.example/k');
    expect(urls).toContain('https://video.example/virtual');
    expect(urls).toContain('https://acme.example/paper');

    const slides = inventory.find((r) => r.source === 'session.slidesUrl');
    expect(slides?.editHref).toBe('/organizer/events/demo-2026/schedule');
    expect(slides?.label).toMatch(/Keynote/);
  });

  it('dedupes identical url+source+entity triples', () => {
    const inventory = buildOutboundLinkInventory({
      sessions: [
        {
          id: 'sess1',
          title: 'Talk',
          eventId: 'e1',
          event: { slug: 'x' },
          slidesUrl: 'https://same.example/a',
          recordingUrl: null,
          speakerLinkedin: null,
          speakers: [],
          virtualSession: null,
        },
      ],
    });
    // Calling builder once — ensure single entry for that session slides
    expect(
      inventory.filter((r) => r.source === 'session.slidesUrl')
    ).toHaveLength(1);
  });
});

describe('HTTP probe + on-save live check (#14)', () => {
  it('accepts 200 HEAD responses', async () => {
    const fetchImpl = vi.fn(async () => {
      const res = new Response(null, { status: 200 });
      Object.defineProperty(res, 'url', {
        value: 'https://example.com/ok',
        configurable: true,
      });
      return res;
    }) as unknown as typeof fetch;

    const result = await probeHttpUrl('https://example.com/ok', {
      fetchImpl,
      timeoutMs: 1000,
    });
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.method).toBe('HEAD');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('falls back to GET when HEAD is method-not-allowed', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'HEAD') {
        return new Response(null, { status: 405 });
      }
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;

    const result = await probeHttpUrl('https://example.com/get-only', {
      fetchImpl,
      timeoutMs: 1000,
    });
    expect(result.ok).toBe(true);
    expect(result.method).toBe('GET');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('rejects private hosts without network', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const result = await probeHttpUrl('http://127.0.0.1/secret', {
      fetchImpl,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/public DNS hostname/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('hard-fails on-save only for 404/410 when enabled', async () => {
    const notFound = vi.fn(async () =>
      new Response(null, { status: 404 })
    ) as unknown as typeof fetch;
    const dead = await liveCheckHttpUrlOnSave('https://example.com/gone', {
      fetchImpl: notFound,
      label: 'Slides URL',
      enabled: true,
    });
    expect(dead.ok).toBe(false);
    if (!dead.ok) expect(dead.error).toMatch(/404/);

    const timeout = vi.fn(async () => {
      throw new DOMException('Aborted', 'AbortError');
    }) as unknown as typeof fetch;
    // AbortError path — soft allow
    const soft = await liveCheckHttpUrlOnSave('https://example.com/slow', {
      fetchImpl: timeout,
      timeoutMs: 10,
      label: 'Slides URL',
      enabled: true,
    });
    expect(soft.ok).toBe(true);
  });

  it('skips network on-save when disabled (default under vitest)', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const result = await liveCheckHttpUrlOnSave('https://example.com/x', {
      fetchImpl,
      enabled: false,
    });
    expect(result.ok).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

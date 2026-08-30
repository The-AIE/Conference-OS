/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

const mocks = vi.hoisted(() => {
  function pngWithSize(width: number, height: number): ArrayBuffer {
    // Signature + IHDR length/type/data (CRC unused — tests only parse IHDR).
    const out = new ArrayBuffer(33);
    const view = new DataView(out);
    const bytes = new Uint8Array(out);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    view.setUint32(8, 13);
    bytes[12] = 0x49; // I
    bytes[13] = 0x48; // H
    bytes[14] = 0x44; // D
    bytes[15] = 0x52; // R
    view.setUint32(16, width);
    view.setUint32(20, height);
    bytes[24] = 8;
    bytes[25] = 2;
    return out;
  }
  return {
    findUnique: vi.fn(),
    lastRender: {
      element: null as unknown,
      width: 0,
      height: 0,
    },
    pngWithSize,
  };
});

const pngWithSize = mocks.pngWithSize;

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.findUnique },
  },
}));

vi.mock('@/lib/public-app-url', () => ({
  resolvePublicAppOrigin: () => 'https://icons.test',
}));

vi.mock('next/og', () => ({
  ImageResponse: class extends Response {
    constructor(
      element: unknown,
      options: { width?: number; height?: number } = {}
    ) {
      const width = options.width ?? 0;
      const height = options.height ?? 0;
      mocks.lastRender.element = element;
      mocks.lastRender.width = width;
      mocks.lastRender.height = height;
      super(mocks.pngWithSize(width, height), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }
  },
}));

import Icon, {
  generateImageMetadata,
  runtime as iconRuntime,
} from '../../src/app/events/[eventSlug]/icon';
import AppleIcon, {
  runtime as appleRuntime,
  size as appleSize,
} from '../../src/app/events/[eventSlug]/apple-icon';
import { renderEventIconResponse } from '@/lib/event-icon-response';

function pngIhdr(bytes: Uint8Array): { width: number; height: number } {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  expect(bytes.length).toBeGreaterThan(24);
  for (let i = 0; i < 8; i++) {
    expect(bytes[i]).toBe(sig[i]);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunkType = String.fromCharCode(
    bytes[12]!,
    bytes[13]!,
    bytes[14]!,
    bytes[15]!
  );
  expect(chunkType).toBe('IHDR');
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

async function pngFrom(res: Response): Promise<Uint8Array> {
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toMatch(/image\/png/);
  return new Uint8Array(await res.arrayBuffer());
}

function elementChildren(node: unknown): ReactNode {
  return (node as ReactElement<{ children?: ReactNode }>)?.props?.children;
}

function hasImgChild(node: unknown): boolean {
  const kids = elementChildren(node);
  const list = Array.isArray(kids) ? kids : [kids];
  return list.some(
    (kid) =>
      kid != null &&
      typeof kid === 'object' &&
      'type' in kid &&
      (kid as ReactElement).type === 'img'
  );
}

function letterChild(node: unknown): string | null {
  const kids = elementChildren(node);
  if (typeof kids === 'string') return kids;
  const list = Array.isArray(kids) ? kids : [kids];
  const text = list.find((kid) => typeof kid === 'string');
  return typeof text === 'string' ? text : null;
}

describe('event icon ImageResponse routes (#1752)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    mocks.findUnique.mockReset();
    mocks.lastRender.element = null;
    mocks.lastRender.width = 0;
    mocks.lastRender.height = 0;
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('declares nodejs runtime on both metadata files', () => {
    expect(iconRuntime).toBe('nodejs');
    expect(appleRuntime).toBe('nodejs');
    expect(appleSize).toEqual({ width: 180, height: 180 });
    expect(generateImageMetadata().map((m) => m.id)).toEqual([
      '32',
      '192',
      '512',
    ]);
  });

  it('renders a letter-mark PNG when logoUrl is unset', async () => {
    mocks.findUnique.mockResolvedValue({
      name: 'Orbital Summit',
      logoUrl: null,
      themeDarkBg: '#112233',
      themePrimaryColor: '#445566',
    });

    const bytes = await pngFrom(
      await renderEventIconResponse({
        eventSlug: 'letter-event',
        edge: 32,
      })
    );
    expect(pngIhdr(bytes)).toEqual({ width: 32, height: 32 });
    expect(hasImgChild(mocks.lastRender.element)).toBe(false);
    expect(letterChild(mocks.lastRender.element)).toBe('O');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders a logo-crop PNG when logoUrl is set (distinct from letter-mark)', async () => {
    mocks.findUnique.mockResolvedValue({
      name: 'Orbital Summit',
      logoUrl: null,
      themeDarkBg: '#112233',
      themePrimaryColor: '#445566',
    });
    const letterBytes = await pngFrom(
      await renderEventIconResponse({ eventSlug: 'letter-event', edge: 32 })
    );
    expect(letterChild(mocks.lastRender.element)).toBe('O');
    expect(hasImgChild(mocks.lastRender.element)).toBe(false);

    mocks.findUnique.mockResolvedValue({
      name: 'Orbital Summit',
      logoUrl: 'https://cdn.example/logo.png',
      themeDarkBg: '#112233',
      themePrimaryColor: '#445566',
    });
    fetchMock.mockResolvedValue(
      new Response(pngWithSize(8, 8), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    );
    const logoBytes = await pngFrom(
      await renderEventIconResponse({ eventSlug: 'logo-event', edge: 32 })
    );
    expect(pngIhdr(logoBytes)).toEqual({ width: 32, height: 32 });
    expect(pngIhdr(letterBytes)).toEqual({ width: 32, height: 32 });
    expect(hasImgChild(mocks.lastRender.element)).toBe(true);
    expect(letterChild(mocks.lastRender.element)).toBeNull();
    expect(fetchMock).toHaveBeenCalled();
    const fetched = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(fetched.some((u) => u.includes('cdn.example/logo.png'))).toBe(true);
  });

  it('Icon and AppleIcon route handlers return sized PNGs', async () => {
    mocks.findUnique.mockResolvedValue({
      name: 'All Things AI',
      logoUrl: null,
      themeDarkBg: '#0b1426',
      themePrimaryColor: '#307fe2',
    });

    const icon32 = await Icon({
      params: Promise.resolve({ eventSlug: 'all-things-ai-2026' }),
      id: Promise.resolve('32'),
    });
    expect(pngIhdr(await pngFrom(icon32))).toEqual({ width: 32, height: 32 });

    const icon192 = await Icon({
      params: Promise.resolve({ eventSlug: 'all-things-ai-2026' }),
      id: Promise.resolve('192'),
    });
    expect(pngIhdr(await pngFrom(icon192))).toEqual({ width: 192, height: 192 });

    const apple = await AppleIcon({
      params: Promise.resolve({ eventSlug: 'all-things-ai-2026' }),
    });
    expect(pngIhdr(await pngFrom(apple))).toEqual({ width: 180, height: 180 });
    expect(letterChild(mocks.lastRender.element)).toBe('A');
  });
});

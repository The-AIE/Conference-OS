/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SPEAKER_SLIDES_MAX_BYTES } from '@/lib/speaker-slides-upload';

const mocks = vi.hoisted(() => ({
  isClerkConfigured: true as boolean,
  getCurrentUserOrTestIdentity: vi.fn(),
  authorizeSpeakerSlidesUpload: vi.fn(),
  persistSpeakerSlidesUpload: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  attachmentFindUnique: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  get isClerkConfigured() { return mocks.isClerkConfigured; },
}));
vi.mock('@/lib/test-mode-server', () => ({
  getCurrentUserOrTestIdentity: mocks.getCurrentUserOrTestIdentity,
}));
vi.mock('@/lib/speaker-slides-access', () => ({
  authorizeSpeakerSlidesUpload: mocks.authorizeSpeakerSlidesUpload,
  persistSpeakerSlidesUpload: mocks.persistSpeakerSlidesUpload,
}));
vi.mock('@/lib/db', () => ({
  prisma: { projectTaskAttachment: { findUnique: mocks.attachmentFindUnique } },
}));
vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

import { ourFileRouter } from '@/app/api/uploadthing/core';

const SPEAKER = {
  id: 'user_speaker_1',
  email: 'ada@example.org',
  verifiedEmails: ['ada@example.org'],
  firstName: 'Ada',
  lastName: 'Lovelace',
  imageUrl: null,
  role: 'attendee',
};

const UPDATED_AT = '2027-01-02T12:00:00.000Z';

type MiddlewareFn = (args: {
  input: { submissionId: string; expectedUpdatedAt: string; expectedSessionSlidesUrl: string | null };
  files: Array<{ name: string; size: number; type: string }>;
}) => Promise<Record<string, unknown>>;

type CompleteFn = (args: {
  metadata: {
    userId: string;
    email?: string;
    verifiedEmails?: string[];
    submissionId: string;
    sessionId: string;
    eventId: string;
    expectedUpdatedAt: string;
    expectedSessionSlidesUrl: string | null;
  };
  file: { key: string; name: string; size: number; type: string; url: string; ufsUrl: string };
}) => Promise<Record<string, unknown>>;

function middleware(): MiddlewareFn {
  return (ourFileRouter.speakerSlides as unknown as { middleware: MiddlewareFn }).middleware;
}
function onUploadComplete(): CompleteFn {
  return (ourFileRouter.speakerSlides as unknown as { onUploadComplete: CompleteFn }).onUploadComplete;
}

const PDF = new TextEncoder().encode('%PDF-1.4 slides');
const metadata = {
  userId: SPEAKER.id,
  email: SPEAKER.email,
  verifiedEmails: SPEAKER.verifiedEmails,
  submissionId: 'talk-1',
  sessionId: 'session-1',
  eventId: 'event-1',
  expectedUpdatedAt: UPDATED_AT,
  expectedSessionSlidesUrl: null,
};

describe('speakerSlides UploadThing route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isClerkConfigured = true;
    mocks.getCurrentUserOrTestIdentity.mockResolvedValue(SPEAKER);
    mocks.authorizeSpeakerSlidesUpload.mockResolvedValue({
      submissionId: 'talk-1', sessionId: 'session-1', eventId: 'event-1', updatedAt: UPDATED_AT,
    });
    mocks.persistSpeakerSlidesUpload.mockResolvedValue({
      serveUrl: 'http://localhost:3000/api/speaker/sessions/session-1/slides',
      updatedAt: '2027-01-02T12:00:00.001Z',
    });
    mocks.attachmentFindUnique.mockResolvedValue(null);
    mocks.deleteUploadThingFiles.mockResolvedValue({ attempted: 1, deleted: true, orphanedKeys: [] });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(PDF, { status: 200 })));
  });

  it('lets a non-admin owner start and finish a slides upload', async () => {
    const meta = await middleware()({
      input: { submissionId: 'talk-1', expectedUpdatedAt: UPDATED_AT, expectedSessionSlidesUrl: null },
      files: [{ name: 'deck.pdf', size: 2048, type: 'application/pdf' }],
    });
    expect(meta).toEqual(expect.objectContaining({
      userId: SPEAKER.id, submissionId: 'talk-1', sessionId: 'session-1',
    }));
    const result = await onUploadComplete()({
      metadata,
      file: {
        key: 'ut_slides_ok', name: 'deck.pdf', size: PDF.length, type: 'application/pdf',
        url: 'https://utfs.io/f/ut_slides_ok', ufsUrl: 'https://utfs.io/f/ut_slides_ok',
      },
    });
    expect(result).toMatchObject({
      ok: true,
      url: 'http://localhost:3000/api/speaker/sessions/session-1/slides',
      updatedAt: '2027-01-02T12:00:00.001Z',
    });
    expect(mocks.persistSpeakerSlidesUpload).toHaveBeenCalledWith({
      actor: {
        id: SPEAKER.id, email: SPEAKER.email, verifiedEmails: SPEAKER.verifiedEmails,
      },
      submissionId: 'talk-1',
      sessionId: 'session-1',
      providerUrl: 'https://utfs.io/f/ut_slides_ok',
      expectedUpdatedAt: UPDATED_AT,
      expectedSessionSlidesUrl: null,
    });
  });

  it('finishes a valid upload when the completion webhook has no browser session', async () => {
    mocks.getCurrentUserOrTestIdentity.mockResolvedValue(null);
    const result = await onUploadComplete()({
      metadata,
      file: {
        key: 'ut_slides_webhook', name: 'deck.pdf', size: PDF.length, type: 'application/pdf',
        url: 'https://utfs.io/f/ut_slides_webhook', ufsUrl: 'https://utfs.io/f/ut_slides_webhook',
      },
    });
    expect(result).toMatchObject({ ok: true });
    expect(mocks.authorizeSpeakerSlidesUpload).toHaveBeenCalledWith(
      { id: SPEAKER.id, email: SPEAKER.email, verifiedEmails: SPEAKER.verifiedEmails },
      'talk-1',
    );
    expect(mocks.persistSpeakerSlidesUpload).toHaveBeenCalled();
  });

  it('denies a cross-speaker upload before presign', async () => {
    mocks.authorizeSpeakerSlidesUpload.mockResolvedValue(null);
    await expect(middleware()({
      input: { submissionId: 'talk-other', expectedUpdatedAt: UPDATED_AT, expectedSessionSlidesUrl: null },
      files: [{ name: 'deck.pdf', size: 2048, type: 'application/pdf' }],
    })).rejects.toThrow(/Unauthorized/i);
  });

  it('rejects an oversized file before presign', async () => {
    await expect(middleware()({
      input: { submissionId: 'talk-1', expectedUpdatedAt: UPDATED_AT, expectedSessionSlidesUrl: null },
      files: [{ name: 'deck.pdf', size: SPEAKER_SLIDES_MAX_BYTES + 1, type: 'application/pdf' }],
    })).rejects.toThrow(/byte/i);
    expect(mocks.authorizeSpeakerSlidesUpload).not.toHaveBeenCalled();
  });

  it('rejects a bad file type after sniffing and deletes the provider file', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('MZ executable', { status: 200 })));
    const result = await onUploadComplete()({
      metadata,
      file: {
        key: 'ut_slides_bad', name: 'deck.pdf', size: 12, type: 'application/pdf',
        url: 'https://utfs.io/f/ut_slides_bad', ufsUrl: 'https://utfs.io/f/ut_slides_bad',
      },
    });
    expect(result).toMatchObject({ ok: false, error: 'File type not allowed' });
    expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['ut_slides_bad']);
    expect(mocks.persistSpeakerSlidesUpload).not.toHaveBeenCalled();
  });
});

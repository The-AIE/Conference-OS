/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, expectTypeOf, it, vi } from 'vitest';
import type { OurFileRouter } from '@/lib/uploadthing/router';
import { generateUploadButton, generateUploadDropzone, generateReactHelpers } from '@uploadthing/react';
vi.mock('@uploadthing/react', () => ({
  generateUploadButton: vi.fn(() => function Button() {}),
  generateUploadDropzone: vi.fn(() => function Dropzone() {}),
  generateReactHelpers: vi.fn(() => ({ useUploadThing: function useUpload() {} })),
}));
it('upload helpers retain factory results, default arguments and the exact shared router type', async () => {
  const { UploadButton, UploadDropzone, useUploadThing } = await import('@/lib/uploadthing');
  expectTypeOf(UploadButton).toEqualTypeOf<ReturnType<typeof generateUploadButton<OurFileRouter>>>();
  expectTypeOf(UploadDropzone).toEqualTypeOf<ReturnType<typeof generateUploadDropzone<OurFileRouter>>>();
  expectTypeOf(useUploadThing).toEqualTypeOf<ReturnType<typeof generateReactHelpers<OurFileRouter>>['useUploadThing']>();
  expect(generateUploadButton).toHaveBeenCalledExactlyOnceWith();
  expect(generateUploadDropzone).toHaveBeenCalledExactlyOnceWith();
  expect(generateReactHelpers).toHaveBeenCalledExactlyOnceWith();
  expect([UploadButton, UploadDropzone, useUploadThing]).toEqual([
    vi.mocked(generateUploadButton).mock.results[0].value, vi.mocked(generateUploadDropzone).mock.results[0].value,
    vi.mocked(generateReactHelpers).mock.results[0].value.useUploadThing]);
});

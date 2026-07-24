/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');

/**
 * Static regression: group registration must not enumerate discount codes to
 * the client (HTML/props). Codes are free-text + validated server-side.
 */
describe('group discount code privacy (#381)', () => {
  const groupPage = readFileSync(
    path.join(
      root,
      'src/app/(public)/events/[eventSlug]/register/group/page.tsx'
    ),
    'utf8'
  );
  const groupClient = readFileSync(
    path.join(
      root,
      'src/app/(public)/events/[eventSlug]/register/group/group-client.tsx'
    ),
    'utf8'
  );
  const groupActions = readFileSync(
    path.join(
      root,
      'src/app/(public)/events/[eventSlug]/register/group/actions.ts'
    ),
    'utf8'
  );
  const registerPage = readFileSync(
    path.join(
      root,
      'src/app/(public)/events/[eventSlug]/register/page.tsx'
    ),
    'utf8'
  );

  it('group page does not load or pass a discount code list to the client', () => {
    expect(groupPage).not.toMatch(/discountCodes\s*:/);
    expect(groupPage).not.toMatch(/discountCodes\s*=/);
    expect(groupPage).not.toMatch(/prisma\.discountCode/);
    expect(groupClient).not.toMatch(/discountCodes/);
  });

  it('group form uses free-text discount code input, not a code <select>', () => {
    expect(groupClient).toMatch(/name=["']discountCode["']/);
    expect(groupClient).toMatch(/placeholder=.*code/i);
    // No option list of codes
    expect(groupClient).not.toMatch(/discountCodes\.map/);
    expect(groupClient).not.toMatch(/name=["']discountCodeId["']/);
  });

  it('group createOrder validates code server-side by string lookup', () => {
    expect(groupActions).toMatch(/discountCode\?:/);
    expect(groupActions).toMatch(/code:\s*codeText/);
    expect(groupActions).toMatch(/toUpperCase/);
    // Must not accept only client-supplied code ids without a free-text path
    expect(groupActions).not.toMatch(
      /where:\s*\{\s*id:\s*input\.discountCodeId/
    );
  });

  it('individual register page does not ship a discount code catalog in props', () => {
    expect(registerPage).not.toMatch(/discountCodes/);
    // #198: catalog uses publicCatalogTicketTypeWhere + ladder annotation
    // (purchasability is evaluated, not only sale-window WHERE).
    expect(registerPage).toMatch(/publicCatalogTicketTypeWhere/);
  });
});

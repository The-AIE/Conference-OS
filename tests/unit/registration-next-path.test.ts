/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  confirmationPathForToken,
  postRegistrationPath,
} from '@/lib/registration-next-path';

const TOKEN = 'eyJraW5kIjoiY29uZmlybSJ9.sig+/=';

describe('postRegistrationPath', () => {
  it('sends an anonymous registrant straight to confirmation, skipping the karma hop', () => {
    expect(
      postRegistrationPath({
        eventSlug: 'example-conf-2027',
        confirmationToken: TOKEN,
        registrationId: 'reg-1',
        offerKarmaStep: false,
      })
    ).toBe(`/events/example-conf-2027/confirmation?token=${encodeURIComponent(TOKEN)}`);
  });

  it('routes an account holder through the karma step with the signed token', () => {
    expect(
      postRegistrationPath({
        eventSlug: 'example-conf-2027',
        confirmationToken: TOKEN,
        registrationId: 'reg-1',
        offerKarmaStep: true,
      })
    ).toBe(`/events/example-conf-2027/register/karma?token=${encodeURIComponent(TOKEN)}`);
  });

  it('keeps the self-skipping karma route when the server verdict is missing', () => {
    expect(
      postRegistrationPath({
        eventSlug: 'example-conf-2027',
        confirmationToken: TOKEN,
        registrationId: 'reg-1',
      })
    ).toBe(`/events/example-conf-2027/register/karma?token=${encodeURIComponent(TOKEN)}`);
  });

  it('lets the karma page sign the confirmation URL when no token was issued', () => {
    expect(
      postRegistrationPath({
        eventSlug: 'example-conf-2027',
        confirmationToken: null,
        registrationId: 'reg-1',
        offerKarmaStep: false,
      })
    ).toBe('/events/example-conf-2027/register/karma?registrationId=reg-1');
  });

  it('omits the query when neither token nor registration id exists', () => {
    expect(
      postRegistrationPath({
        eventSlug: 'example-conf-2027',
        confirmationToken: null,
        registrationId: null,
        offerKarmaStep: true,
      })
    ).toBe('/events/example-conf-2027/register/karma');
  });
});

describe('confirmationPathForToken', () => {
  it('URI-encodes the token so base64 padding and separators survive', () => {
    const path = confirmationPathForToken('example-conf-2027', TOKEN);
    expect(new URL(path, 'http://localhost').searchParams.get('token')).toBe(TOKEN);
  });
});

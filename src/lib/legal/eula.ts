/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Single source of truth for the ConferenceOS EULA shown during first-run
 * setup (#107). Since #1071 this is an AGPL-3.0-or-later notice plus operator
 * terms, not a restrictive EULA: it must never add terms that restrict AGPL
 * rights. Keep this text aligned with docs/EULA.md. Bump EULA_VERSION whenever the
 * substantive terms change so installers are re-prompted.
 */

/** Version string stored on EulaAcceptance.version when accepted. */
export const EULA_VERSION = "2.0";

/** Effective date for the current EULA text. */
export const EULA_EFFECTIVE_DATE = "2026-09-28";

export const EULA_TITLE = "License & Operator Terms";

/**
 * Full EULA body presented in the setup UI (scrollable). Mirrors docs/EULA.md.
 * Markdown-ish formatting is preserved for readable pre-wrap display.
 */
export const EULA_TEXT = `# License & Operator Terms

**Version ${EULA_VERSION} — effective ${EULA_EFFECTIVE_DATE}**

**IMPORTANT — READ CAREFULLY.** ConferenceOS (the "Software") is free and open source software, Copyright (c) 2026 Mark R. Hinkle. It is licensed to you under the **GNU Affero General Public License, version 3 or (at your option) any later version** ("AGPL"). The full license text is in the \`LICENSE\` file distributed with the Software and at https://www.gnu.org/licenses/agpl-3.0.html. These Operator Terms summarize your obligations as the person or entity setting up an instance ("Operator," "you"). **Nothing in these terms restricts any right the AGPL grants you; if anything here conflicts with the AGPL, the AGPL controls.**

## 1. Your license
You may run, study, copy, modify, and redistribute the Software under the AGPL. You do not need to click "I Agree" to receive those rights; acceptance here records that you have read these terms before operating an instance.

## 2. Offering source to network users
If you modify the Software and let users interact with your modified version over a network (for example, attendees, speakers, or sponsors using your hosted instance), AGPL section 13 requires you to offer those users the Corresponding Source of your modified version, under the AGPL, at no charge. Running the Software unmodified does not create additional obligations beyond keeping license and copyright notices intact.

## 3. Names and logos
The AGPL does not grant rights to the ConferenceOS or All Things AI names, logos, or branding. If you distribute or host a modified version, do not present it as the official ConferenceOS product or as an All Things AI event.

## 4. Your data and compliance
You are solely responsible for the data you and your attendees, speakers, and sponsors submit to your instance, and for complying with all applicable laws — including data-protection, consent, anti-spam, payment, and accessibility laws — in your operation of the Software. The copyright holder does not control your instance or its data.

## 5. Third-party services
The Software integrates with third-party services (hosting, database, payment, email, SMS, AI providers, and others). Your use of those services is governed by their terms, and you are responsible for obtaining, securing, and paying for your own credentials and accounts.

## 6. No warranty
THE SOFTWARE IS PROVIDED "AS IS," WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE, AS DESCRIBED IN SECTIONS 15 AND 16 OF THE AGPL.

## 7. Limitation of liability
TO THE EXTENT PERMITTED BY LAW, AND AS DESCRIBED IN SECTIONS 16 AND 17 OF THE AGPL, THE COPYRIGHT HOLDER AND CONTRIBUTORS SHALL NOT BE LIABLE FOR ANY DAMAGES ARISING OUT OF THE USE OR INABILITY TO USE THE SOFTWARE.

---

Acceptance is recorded with the accepting user, this version of the Operator Terms, and a timestamp. Questions: **mrhinkle@peripety.com**

*This document is a template and not legal advice; have counsel review before relying on it.*`;

/**
 * Pure gate: setup may proceed when the current version was already accepted
 * (idempotent re-run) or when the request explicitly records acceptance.
 */
export function isEulaAcceptanceSatisfied(input: {
  alreadyAcceptedCurrentVersion: boolean;
  acceptedInRequest: boolean;
}): boolean {
  return input.alreadyAcceptedCurrentVersion || input.acceptedInRequest;
}

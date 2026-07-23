/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Single source of truth for the ConferenceOS EULA shown during first-run
 * setup (#107). Keep this text aligned with docs/EULA.md (and the proprietary
 * LICENSE / CONTRIBUTING.md IP posture). Bump EULA_VERSION whenever the
 * substantive terms change so installers are re-prompted.
 */

/** Version string stored on EulaAcceptance.version when accepted. */
export const EULA_VERSION = "1.0";

/** Effective date for the current EULA text. */
export const EULA_EFFECTIVE_DATE = "2026-07-18";

export const EULA_TITLE = "End-User License Agreement (EULA)";

/**
 * Full EULA body presented in the setup UI (scrollable). Mirrors docs/EULA.md.
 * Markdown-ish formatting is preserved for readable pre-wrap display.
 */
export const EULA_TEXT = `# End-User License Agreement (EULA)

**Version ${EULA_VERSION} — effective ${EULA_EFFECTIVE_DATE}**

**IMPORTANT — READ CAREFULLY.** This End-User License Agreement ("Agreement") is a legal agreement between you, or the entity you represent ("Licensee," "you"), and Mark R. Hinkle ("Licensor," "we"), governing your setup and use of the ConferenceOS software, including its source code, documentation, and related materials (the "Software"). **By setting up, deploying, installing, accessing, or using the Software — including by clicking "I Agree" during setup — you accept and agree to be bound by this Agreement.** If you do not agree, do not set up or use the Software.

## 1. License grant
Subject to your continued compliance with this Agreement, Licensor grants you a limited, non-exclusive, non-transferable, non-sublicensable, revocable license to set up and run the Software to operate your own events. **The Software is licensed, not sold.**

## 2. Ownership
The Software is the proprietary property of Mark R. Hinkle and is protected by copyright and other intellectual-property laws. All right, title, and interest in and to the Software — including all copies, modifications, and derivative works — remain with Licensor. No rights are granted except as expressly stated here.

## 3. Restrictions
You shall not, and shall not permit others to: (a) copy, distribute, resell, rent, lease, sublicense, or otherwise make the Software available to any third party except to run your own events; (b) offer the Software, or any service substantially based on it, as a hosted or managed service to third parties (no competing service); (c) modify, translate, or create derivative works for distribution; (d) reverse engineer, decompile, or disassemble the Software except to the extent applicable law expressly permits; (e) remove or alter any proprietary notices, including copyright headers; or (f) use the Software in violation of any law.

## 4. Your data and compliance
You are solely responsible for the data you and your attendees, speakers, and sponsors submit to your instance, and for complying with all applicable laws — including data-protection, consent, anti-spam, payment, and accessibility laws — in your operation of the Software. Licensor does not control your instance or its data.

## 5. Third-party services
The Software integrates with third-party services (hosting, database, payment, email, SMS, AI providers, and others). Your use of those services is governed by their terms, and you are responsible for obtaining, securing, and paying for your own credentials and accounts.

## 6. No warranty
THE SOFTWARE IS PROVIDED "AS IS" AND "AS AVAILABLE," WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT. LICENSOR DOES NOT WARRANT THAT THE SOFTWARE WILL BE ERROR-FREE OR UNINTERRUPTED.

## 7. Limitation of liability
TO THE MAXIMUM EXTENT PERMITTED BY LAW, LICENSOR SHALL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, OR ANY LOSS OF PROFITS, REVENUE, DATA, OR GOODWILL, ARISING FROM OR RELATED TO THE SOFTWARE. LICENSOR'S TOTAL AGGREGATE LIABILITY SHALL NOT EXCEED USD $100.

## 8. Termination
This Agreement is effective until terminated. It terminates automatically if you breach any term. On termination you must stop using and delete all copies of the Software. Sections 2, 3, 6, 7, and 9 survive termination.

## 9. General
This Agreement is governed by the laws of the State of North Carolina, USA, without regard to conflict-of-laws rules. If any provision is unenforceable, the remainder stays in effect. This is the entire agreement regarding the Software and supersedes prior understandings.

---

Acceptance is recorded with the accepting user, this Agreement's version, and a timestamp. Contact for licensing: **mrhinkle@peripety.com**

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

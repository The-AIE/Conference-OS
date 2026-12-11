/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Client-safe composition only; policy and provider vocabulary belong to their domains.
export { VOLUNTEER_RECORDS_BLOCK_DELETE as DELETE_REFUSAL } from "./event-lifecycle-policy";
export { CUSTOM_HEAD_SCRIPTS_VALIDATION_ERROR as TRACKING_FAILURE } from "./security-headers-policy";
export { integrationMessages, integrationErrors } from "./integrations/notification-contract";

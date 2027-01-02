/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Invitation delivery for approved community partner organizers (#891).
 *
 * - `plan`: the pure delivery decision. Import it directly from tests and other pure code.
 * - `claim`: the serializable claim of one recipient, for the worker and for a manager's retry.
 * - `dispatch`: binding, the provider call, recovery and the manager's progress view.
 *
 * This barrel is server-only because `claim` and `dispatch` are.
 */
export * from "./claim";
export * from "./dispatch";
export { deliveryFence, deliveryPlan, deliverySelect, type DeliveryScope } from "./plan";

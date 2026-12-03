/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import template from "../../config/install-database-map.json";
import { resolveOperatorIdentifiers } from "../../scripts/lib/operator-identifiers.mjs";

export default {
  get installs() { return resolveOperatorIdentifiers(template).installs; },
};

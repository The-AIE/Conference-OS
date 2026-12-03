#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail
inventory=$(jq -ce 'select(type == "object" and length > 0)' config/database-identifiers.example.json)
printf 'CONFERENCEOS_DATABASE_IDENTIFIERS=%s\n' "$inventory" >> "$GITHUB_ENV"

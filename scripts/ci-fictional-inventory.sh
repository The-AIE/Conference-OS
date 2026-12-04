#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail
inventory=$(jq -ce 'select(type == "object" and length > 0)' config/database-identifiers.example.json)
printf 'CONFERENCEOS_DATABASE_IDENTIFIERS=%s\n' "$inventory" >> "$GITHUB_ENV"
programs=$(jq -ce '. + {"example-conf-2026": .["example-conf-2027"]}' config/examples/scholarship-programs.example.json)
printf 'SCHOLARSHIP_PROGRAMS_JSON=%s\n' "$programs" >> "$GITHUB_ENV"

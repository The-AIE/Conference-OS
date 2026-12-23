#!/usr/bin/env bash
# Copyright (c) 2026 Mark R. Hinkle
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

if [[ $# -eq 0 ]]; then
  printf '%s\n' 'ci-ephemeral-app-keys: at least one variable name is required' >&2
  exit 64
fi

: "${GITHUB_ENV:?ci-ephemeral-app-keys: GITHUB_ENV is required}"

seen=' '
for name in "$@"; do
  case "$name" in
    SECRETS_ENCRYPTION_KEY | NEXTAUTH_SECRET) ;;
    *)
      printf 'ci-ephemeral-app-keys: unsupported variable name: %s\n' "$name" >&2
      exit 64
      ;;
  esac

  if [[ "$seen" == *" $name "* ]]; then
    printf 'ci-ephemeral-app-keys: duplicate variable name: %s\n' "$name" >&2
    exit 64
  fi
  seen+="$name "
done

for name in "$@"; do
  value=$(openssl rand -base64 32)
  printf '::add-mask::%s\n' "$value"
  printf '%s=%s\n' "$name" "$value" >> "$GITHUB_ENV"
done

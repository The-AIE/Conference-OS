#!/usr/bin/env bash
# Bounded Playwright browser + OS-deps install for GitHub Actions.
# Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
#
# #1397 / #1415 / #1423: apt/dpkg is not kill-safe, so a wedged install must
# still fail the job in bounded time. GNU `timeout --kill-after` escalates to
# SIGKILL because plain `timeout` sends SIGTERM and then waits forever if the
# child blocks that signal.
#
# #1423: `npx playwright install-deps` wraps apt and reports only
# "exited with code: 100". Capture the installer output (and apt's own logs
# when present) and distinguish a real timeout from a fast non-zero exit.
# Do not treat every failure as "timed out after 300s".

set -uo pipefail

# Pinned production values. PLAYWRIGHT_INSTALL_* env overrides are test-only.
# When CI=true or GITHUB_ACTIONS=true they are ignored unless
# PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES=1. ci.yml pins that opt-in to 0 on
# the install step so a prior step cannot enable overrides via GITHUB_ENV.
PINNED_TIMEOUT_SECS=300
PINNED_KILL_AFTER_SECS=15
PINNED_BROWSERS_CMD="npx playwright install chromium"
PINNED_DEPS_CMD="npx playwright install-deps chromium"
PINNED_SKIP_HOST_SETUP=0
PINNED_SKIP_BROWSERS=0
PINNED_SKIP_RECOVER=0
PINNED_EXTRA_LOGS="/var/log/apt/term.log /var/log/apt/history.log /var/log/dpkg.log"
PINNED_RETRY_SLEEP_SECS=5

ci_locked=0
if { [ "${CI:-}" = "true" ] || [ "${GITHUB_ACTIONS:-}" = "true" ]; } \
  && [ "${PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES:-}" != "1" ]; then
  ci_locked=1
fi

RESOLVED=""
pick_install_var() {
  local env_name="$1"
  local pinned="$2"
  local env_val="${!env_name:-}"
  if [ "$ci_locked" -eq 1 ]; then
    if [ -n "$env_val" ] && [ "$env_val" != "$pinned" ]; then
      echo "::warning::Ignoring ${env_name}=${env_val} because CI or GITHUB_ACTIONS is set and PLAYWRIGHT_INSTALL_ALLOW_TEST_OVERRIDES is not 1 (the install step pins that opt-in so GITHUB_ENV cannot enable overrides). Using pinned production value: ${pinned}"
    fi
    RESOLVED="$pinned"
  else
    RESOLVED="${env_val:-$pinned}"
  fi
}

pick_install_var PLAYWRIGHT_INSTALL_TIMEOUT_SECS "$PINNED_TIMEOUT_SECS"
TIMEOUT_SECS="$RESOLVED"
pick_install_var PLAYWRIGHT_INSTALL_KILL_AFTER_SECS "$PINNED_KILL_AFTER_SECS"
KILL_AFTER_SECS="$RESOLVED"
pick_install_var PLAYWRIGHT_INSTALL_BROWSERS_CMD "$PINNED_BROWSERS_CMD"
BROWSERS_CMD="$RESOLVED"
pick_install_var PLAYWRIGHT_INSTALL_DEPS_CMD "$PINNED_DEPS_CMD"
DEPS_CMD="$RESOLVED"
pick_install_var PLAYWRIGHT_INSTALL_SKIP_HOST_SETUP "$PINNED_SKIP_HOST_SETUP"
SKIP_HOST_SETUP="$RESOLVED"
pick_install_var PLAYWRIGHT_INSTALL_SKIP_BROWSERS "$PINNED_SKIP_BROWSERS"
SKIP_BROWSERS="$RESOLVED"
pick_install_var PLAYWRIGHT_INSTALL_SKIP_RECOVER "$PINNED_SKIP_RECOVER"
SKIP_RECOVER="$RESOLVED"
pick_install_var PLAYWRIGHT_INSTALL_EXTRA_LOGS "$PINNED_EXTRA_LOGS"
EXTRA_LOGS="$RESOLVED"
pick_install_var PLAYWRIGHT_INSTALL_RETRY_SLEEP_SECS "$PINNED_RETRY_SLEEP_SECS"
RETRY_SLEEP_SECS="$RESOLVED"

if ! command -v timeout >/dev/null 2>&1; then
  echo "::error::GNU timeout is required for bounded Playwright install"
  exit 1
fi

now_secs() {
  date +%s
}

last_output_line() {
  local file="$1"
  if [ ! -s "$file" ]; then
    echo "(no output)"
    return
  fi
  grep -v '^$' "$file" | tail -n 1
}

dump_extra_logs() {
  local f
  for f in ${EXTRA_LOGS}; do
    if [ -r "$f" ]; then
      echo "::group::tail of ${f} (apt/dpkg log, not Playwright's wrapper)"
      tail -n 80 "$f" || true
      echo "::endgroup::"
    fi
  done
}

# Run $cmd under GNU timeout, stream output live via tee, keep a copy, and
# print an honest warning on failure: "timed out" vs "exited N after Xs".
run_bounded() {
  local label="$1"
  local attempt="$2"
  local cmd="$3"
  local log status start elapsed last
  log="$(mktemp "${TMPDIR:-/tmp}/pw-ci-install.XXXXXX")"
  start="$(now_secs)"

  # Intentional splitting: CI commands are simple argv tokens.
  # shellcheck disable=SC2086
  timeout --kill-after="${KILL_AFTER_SECS}s" "${TIMEOUT_SECS}s" $cmd 2>&1 | tee "$log"
  status=${PIPESTATUS[0]}
  elapsed=$(($(now_secs) - start))

  if [ "$status" -eq 0 ]; then
    rm -f "$log"
    return 0
  fi

  echo "----- ${label} attempt ${attempt} captured output (exit ${status}, ${elapsed}s) -----"
  if [ -s "$log" ]; then
    cat "$log"
  else
    echo "(no stdout/stderr captured)"
  fi
  echo "----- end ${label} attempt ${attempt} captured output -----"

  last="$(last_output_line "$log")"
  rm -f "$log"

  # GNU timeout(1): 124 = command timed out (SIGTERM); 137 = SIGKILL
  # (128+9) after --kill-after. Anything else is the command's own status.
  if [ "$status" -eq 124 ] || [ "$status" -eq 137 ]; then
    echo "::warning::${label} attempt ${attempt} timed out after ${TIMEOUT_SECS}s (timeout exit ${status}; ran ${elapsed}s). last output: ${last}"
  else
    echo "::warning::${label} attempt ${attempt} exited ${status} after ${elapsed}s (not a timeout; budget was ${TIMEOUT_SECS}s). last output: ${last}"
  fi

  dump_extra_logs
  return "$status"
}

setup_dpkg_lock_timeout() {
  if [ "$SKIP_HOST_SETUP" != "0" ]; then
    echo "Skipping dpkg lock host setup (PLAYWRIGHT_INSTALL_SKIP_HOST_SETUP=${SKIP_HOST_SETUP})"
    return 0
  fi

  # #1415: runner boot-time apt (apt-daily / unattended-upgrades) can hold
  # the dpkg frontend lock when this step starts. Make every apt invocation,
  # including those inside `npx playwright install-deps`, wait up to 180s
  # for the lock; also pre-wait so the first deps attempt is not the one
  # that collides. Proceed after the loop either way — Lock::Timeout covers
  # stragglers.
  echo 'DPkg::Lock::Timeout "180";' | sudo tee /etc/apt/apt.conf.d/99-dpkg-lock-timeout
  local waited=0
  while sudo fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock >/dev/null 2>&1; do
    if [ "$waited" -ge 180 ]; then
      break
    fi
    echo "Waiting for dpkg lock to clear (${waited}s/180s)"
    sleep 5
    waited=$((waited + 5))
  done
}

recover_apt() {
  if [ "$SKIP_RECOVER" != "0" ]; then
    echo "Skipping apt recovery (PLAYWRIGHT_INSTALL_SKIP_RECOVER=${SKIP_RECOVER})"
    return 0
  fi
  # Finish any transaction SIGKILL interrupted, then fix broken packages,
  # before the retry. A blind apt retry on a dirty dpkg state is the
  # failure mode that burned the first cold-cache run.
  # --kill-after: do not drop — plain timeout waits forever on a blocked child.
  timeout --kill-after="${KILL_AFTER_SECS}s" 120s sudo DEBIAN_FRONTEND=noninteractive dpkg --configure -a || true
  timeout --kill-after="${KILL_AFTER_SECS}s" 120s sudo DEBIAN_FRONTEND=noninteractive apt-get -f install -y || true
  timeout --kill-after="${KILL_AFTER_SECS}s" 120s sudo apt-get check; echo "apt-get check exited $?"
}

install_browsers() {
  local attempt
  for attempt in 1 2; do
    if run_bounded "Playwright browser download" "$attempt" "$BROWSERS_CMD"; then
      return 0
    fi
    sleep "$RETRY_SLEEP_SECS"
  done
  return 1
}

install_deps() {
  if run_bounded "Playwright OS deps" 1 "$DEPS_CMD"; then
    return 0
  fi
  recover_apt
  if run_bounded "Playwright OS deps" 2 "$DEPS_CMD"; then
    return 0
  fi
  return 1
}

setup_dpkg_lock_timeout

if [ "$SKIP_BROWSERS" = "0" ]; then
  if ! install_browsers; then
    echo "::error::Playwright browser download failed; this is an install failure, not an E2E test failure"
    exit 1
  fi
else
  echo "Skipping browser install (PLAYWRIGHT_INSTALL_SKIP_BROWSERS=${SKIP_BROWSERS})"
fi

if ! install_deps; then
  echo "::error::Playwright OS dependencies failed; this is an install failure, not an E2E test failure"
  exit 1
fi

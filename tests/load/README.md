# Load tests

k6 scripts for the event-day reliability gate (issue #100).

| Script | Purpose |
|---|---|
| `event-day-spike.js` | 9am / doors-open spike: health, event landing, register, schedule, checkout validation probe |

**Full operator guide:** [`docs/runbooks/load-test.md`](../../docs/runbooks/load-test.md)

```bash
# Install k6 once (not an npm dependency — see runbook)
brew install k6   # macOS

# Against local production build
npm run build && npm run start
k6 run tests/load/event-day-spike.js

# Profiles
PROFILE=smoke k6 run tests/load/event-day-spike.js
PROFILE=spike BASE_URL=https://your-preview.vercel.app k6 run tests/load/event-day-spike.js
PROFILE=peak  EVENT_SLUG=conferenceos-demo k6 run tests/load/event-day-spike.js
```

Never run spike/peak profiles against Production.

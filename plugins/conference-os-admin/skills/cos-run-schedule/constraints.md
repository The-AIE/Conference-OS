# Schedule constraints

Editable rule set for `cos-run-schedule`. Change weights, thresholds, and hard
vs soft classification here. The agent must not hardcode different numbers only
in chat.

## Block model (assumption — replace with venue reality)

| Parameter | Default | Notes |
|-----------|---------|-------|
| Standard talk block | 30 minutes | Includes Q&A if CFP said so |
| Lightning block | 10 minutes | Prefer contiguous lightning sets |
| Panel block | 45 minutes | |
| Workshop block | 90 minutes | |
| Keynote block | 40 minutes | Usually non-parallel |
| Room turn (same format) | 5 minutes | Soft if furniture unchanged |
| Room turn (theater → workshop) | 15 minutes | Hard if chairs must move |
| Speaker transit between rooms | 10 minutes | Hard on large campuses; 5 min small hotel |

## Hard rules (must not violate without human waiver)

| ID | Rule |
|----|------|
| H1 | No speaker (or listed co-speaker) in two overlapping sessions |
| H2 | Session length must fit the assigned slot (no silent truncation) |
| H3 | Format must be allowed in the room (from room flags) |
| H4 | Meal and registration blocks are fixed unless organizer moves them |
| H5 | Do not drop a session from the grid to clear a conflict without organizer approval |
| H6 | Do not move a session without recording the change as a proposed or approved fix |

## Soft rules (scored; lower cost is better)

Weights are relative costs used when ranking proposed fixes.

| ID | Rule | Weight (cost) | Default threshold |
|----|------|---------------|-------------------|
| S1 | Expected draw exceeds room capacity | 100 | draw > capacity |
| S2 | Expected draw exceeds comfort fill | 60 | draw > 85% of capacity |
| S3 | High-draw session in bottom-quartile room | 50 | draw rank top 20% and room capacity bottom 25% |
| S4 | Same track all parallel rooms same slot | 30 | all concurrent sessions share one track |
| S5 | Back-to-back near-duplicate topics same room | 40 | title/topic similarity flag |
| S6 | Speaker transit under minimum | 80 | gap < transit default |
| S7 | Room turn under minimum for format change | 70 | gap < turn default |
| S8 | Track under-represented on a given day | 20 | day has zero sessions in a major track |
| S9 | Single speaker more than N sessions/day | 25 | N = 2 default |

**Weight interpretation:** when proposing fixes, prefer solutions that reduce
total soft cost without breaking hard rules. Always show the human the cost
tradeoff; do not auto-apply.

## Expected draw assumptions

If the organizer has no estimates, use these **labeled assumptions** and ask for
overrides:

| Signal | Assumed draw |
|--------|--------------|
| Keynote | 90% of venue capacity for that room |
| Known community celebrity / very high prior ratings | 70% of largest room capacity |
| Standard talk, mid-track | 40% of assigned room capacity (placeholder until set) |
| Niche or advanced topic | 25% of assigned room capacity |
| Workshop (requires signup) | Cap at room capacity; flag if signup target unknown |
| Lightning in a block | Share parent block audience estimate |

Never present these as measured fact. Prefix with `assumption:` in notes when used.

## Day template (example — edit)

| Time | Block |
|------|-------|
| 08:00–09:00 | Registration / coffee |
| 09:00–09:40 | Keynote |
| 09:40–09:55 | Break / transit |
| 09:55–10:25 | Session block A |
| 10:25–10:40 | Break |
| 10:40–11:10 | Session block B |
| 11:10–11:25 | Break |
| 11:25–11:55 | Session block C |
| 12:00–13:00 | Lunch |
| 13:00–13:30 | Session block D |
| … | Continue per venue |

## Conflict report format

```markdown
### CONFLICT-003 — H1 speaker double-book
- Severity: hard
- Sessions: … / …
- Speaker: …
- Slot: …
- Proposed fixes:
  1. …
  2. …
- Organizer decision: _pending_
```

## Dry-run create/update row

For every proposed write before confirmation:

| op | sessionId (if update) | title | start | end | roomId | trackId | speaker | isPublished | notes |
|----|----------------------|-------|-------|-----|--------|---------|---------|-------------|-------|

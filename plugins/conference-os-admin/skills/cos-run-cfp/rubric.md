# CFP review rubric

Editable scoring model for `cos-run-cfp`. Change weights so they sum to **100**.
Change scale or thresholds to match your program. The agent must read this file
and must not invent a parallel scoring system only in chat.

## Scale

Each criterion is scored **1–5**:

| Score | Meaning |
|-------|---------|
| 1 | Poor fit or insufficient information |
| 2 | Weak; major gaps |
| 3 | Acceptable; meets bar with reservations |
| 4 | Strong; clear value for this audience |
| 5 | Exceptional; prioritize if capacity allows |

## Criteria and weights

| ID | Criterion | Weight (%) | What a 5 looks like | What a 1 looks like |
|----|-----------|------------|---------------------|---------------------|
| C1 | Audience fit | 25 | Directly serves stated audience and event goals | Wrong audience or pure sales pitch |
| C2 | Clarity of idea | 20 | One clear thesis; abstract is specific | Vague, buzzword-only, or multiple unrelated ideas |
| C3 | Depth / evidence | 20 | Concrete practice, data, or lessons learned | Opinion with no grounding |
| C4 | Novelty for this crowd | 15 | Fresh angle or under-heard perspective for *this* event | Exact repeat of last year's mainstage hits |
| C5 | Delivery feasibility | 10 | Fits format/length; speaker can deliver | Needs 3 hours in a 25-min slot, or undefined demo |
| C6 | Learning outcomes | 10 | 3 outcomes an attendee could act on | No takeaway beyond "inspiration" |

**Weight total must equal 100.** If you add or remove a criterion, renormalize weights here.

## Weighted total

```
total = (C1*25 + C2*20 + C3*20 + C4*15 + C5*10 + C6*10) / 100
```

Result is on the same 1–5 scale (weighted average). Round to two decimal places for ranking.

## Decision thresholds (editable)

| Band | Total score | Default proposed decision |
|------|-------------|---------------------------|
| Strong accept | ≥ 4.20 | ACCEPTED (capacity permitting) |
| Discuss / lean accept | 3.60 – 4.19 | Discuss; often ACCEPTED or WAITLISTED |
| Waitlist band | 3.20 – 3.59 | WAITLISTED unless a coverage gap needs them |
| Lean decline | 2.60 – 3.19 | DECLINED unless unique coverage |
| Decline | < 2.60 | DECLINED |

**Capacity rule:** if more talks sit in "strong accept" than slots, rank by total,
then break ties with coverage need (track under-filled first). Document the
tie-break in the dry-run notes. Do not invent extra weight for employer brand.

## Multi-reviewer aggregation

Default assumption: **mean** of independent totals, after dropping a score only
if the organizer rules a COI invalidates it. If only one reviewer scored a talk
(or only the agent scored), mark `single_review=true` and do not treat the
number as final without human confirm.

## Worked example

**Submission:** "Shipping feature flags without melting prod"  
**Track:** Platform engineering  
**Format:** 30-min talk  

| Criterion | Score | Weight | Contribution (score × weight/100) |
|-----------|-------|--------|-------------------------------------|
| C1 Audience fit | 5 | 25% | 1.25 |
| C2 Clarity | 4 | 20% | 0.80 |
| C3 Depth | 4 | 20% | 0.80 |
| C4 Novelty | 3 | 15% | 0.45 |
| C5 Feasibility | 5 | 10% | 0.50 |
| C6 Outcomes | 4 | 10% | 0.40 |
| **Total** | | **100%** | **4.20** |

**Proposed decision at default thresholds:** Strong accept (capacity permitting).

## What this rubric does not do

- It does not auto-balance demographics. Mix reports are separate.
- It does not score slide design (often unavailable at review time).
- It does not replace human confirmation of the full decision batch before
  `set_cfp_status`.

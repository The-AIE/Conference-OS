# FW-04 — Call for papers and organizer review

## Meta

| Field | Value |
|---|---|
| **id** | `FW-04` |
| **audience** | Speaker (public submit) + organizer (review) |
| **routes** | `/events/<slug>/cfp` → `/organizer/events/<slug>/cfp` |
| **auth** | Public for submit; admin for review |
| **seed** | CFP open on demo event |
| **target length** | 75–90 seconds |

## Success proof

Proposal appears in the organizer CFP workspace after public submit (or review queue shows a seeded proposal with status controls).

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Public CFP page. | Speakers submit proposals on the public call-for-papers page while the CFP is open. | 6 |
| 2 | Scroll form fields: title, abstract, format, speaker contact. | Title, abstract, format, and contact details go here. The organizer controls required questions and dates. | 10 |
| 3 | Submit proposal; show confirmation if present. | After submit, speakers wait for organizer decisions through the channel the event names. | 8 |
| 4 | Cut to organizer CFP workspace. List or queue of proposals. | Organizers review proposals inside the event CFP workspace. | 6 |
| 5 | Open one proposal; show review status / actions without destructive bulk accept of real data. | Review, score, and move proposals toward accept, decline, or waitlist according to your process. | 12 |
| 6 | Mention reviewers if UI shows multi-reviewer assignment. | When multi-reviewer is enabled, assign reviewers while final acceptance stays with the organizer. | 8 |
| 7 | Hold on CFP list. | Accepted talks only become public after you build and publish the schedule. | 8 |

## Notes for capture

- Two storage states: public then admin — or use a seeded proposal and skip live submit if CAPTCHA/rate limits block automation.
- Do not expose private reviewer notes in public marketing cuts.

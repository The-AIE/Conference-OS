# CFP reviewer guide

ConferenceOS supports event-scoped CFP reviewer invitations. Organizers invite
reviewers by email; reviewers accept a signed magic link and score proposals in
that event's blind review queue. Only organizers accept, decline, or waitlist a
talk.

![ConferenceOS blind review queue](../../public/help/images/1.0/reviewer-blind-queue.jpg)

_Figure 1 — Organizer Demo Mode previews proposal content and the configured
rubric without exposing submitter identity; invited reviewers use the narrower
reviewer entry point described below._

## Accept an invitation

1. Open **Open review queue** in the organizer's invitation email.
2. Confirm the event and expected organizer before continuing.
3. The signed token is expiring, single-use, and personal. Claiming it creates
   a short-lived browser session scoped to that event.
4. You land on `/events/<event-slug>/reviewer` with the open queue.
5. When the organizer requires a persistent account, sign in using the invited
   email so the assignment can be matched correctly.

Do not forward the link. If it is expired, revoked, exposed, or already used,
ask the organizer to re-invite you from **CFP → Reviewers**.

## Reviewer overview

- Event queue: `/events/<event-slug>/reviewer`
- Multi-event assignment portal for signed-in reviewers: `/reviewer`

Access to one event does not grant access to another. A reviewer assignment
does not grant the organizer workspace.

## Score a proposal

1. Read the complete proposal before scoring.
2. Apply the organizer's rubric consistently. The standard form can ask about
   relevance, clarity, speaker credibility, and overall quality.
3. Put only review-relevant information in notes.
4. Save the score once and verify progress before moving to the next proposal.
5. Contact the organizer if a score was submitted in error.

**Speaker edited** shows the latest change made by the speaker in the event
time zone. If you see **Edited after your score**, read the revised proposal
again. Your score stays in place. Updating it does not clear the flag because
the comparison uses the time you first scored the proposal. The flag stays
hidden while you are recused.

If the event time zone is unsupported, the timestamp uses UTC. If you see
**Edit history unavailable**, you can still review the proposal. Refresh to
check whether the speaker has made changes.

Do not create another account to evade duplicate-score protection. Never copy
unpublished proposal content into a public channel or an unapproved external
tool.

## Conflicts of interest

Recuse when you know the submitter, share an organization or close
relationship, co-authored related work, or have another conflict that could
affect impartial review.

1. Open the proposal.
2. Choose **Recuse from this proposal** and optionally give a short reason.
3. Confirm the recused state; the score form is hidden for that proposal.

Recusal prevents a new score and removes a prior score from organizer
aggregates. Other reviewers do not see the reason. Organizers can see the
recusal and may clear a mistaken recusal with an audit note. Reviewers cannot
un-recuse themselves.

## Confidentiality

Treat unpublished proposals, scores, notes, recusal reasons, committee
discussion, and decisions as confidential. Public speaker and schedule pages
contain only information the organizer has chosen to publish.

## Access problems

- **Expired or revoked link:** ask for a fresh invitation.
- **Already-used link:** reopen the event reviewer route if the session remains
  active, otherwise request a new invitation.
- **Signed in but no queue:** confirm that the organizer assigned the same
  email and has not removed the reviewer.
- **Wrong event:** stop and ask the organizer; do not score through a link for a
  different event.

Do not request broader organizer permissions as a workaround.

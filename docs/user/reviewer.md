# Reviewer guide

ConferenceOS protects reviewer access with the `reviewer` role and with
event-scoped **CFP reviewer** invitations. Organizers invite you by email; you
accept via a signed magic link, then score proposals in the event review queue.

## Accept an invitation (magic link)

1. Open the **Open review queue** link from the organizer's invite email.
2. The link is a signed, expiring, single-use token. On success you receive a
   scoped browser session for **that event only** — a full account is not
   required to start scoring.
3. You land on `/events/<event-slug>/reviewer` with the open CFP queue.
4. Optionally sign in later with the invited email (Clerk) to bind scores to a
   full account; organizers may prefer that for accountability.

If the link is expired, revoked, or already used, ask the organizer to re-invite
you (CFP → Reviewers). Do not share your invitation link; it is personal.

**Auth model:** the invite token is HMAC-signed (not a guessable id). Claiming
it sets a short-lived scoped session cookie. Approval of talks remains
organizer-only.

## Reviewer overview

- Event queue (magic or signed-in): `/events/<event-slug>/reviewer`
- Multi-event portal (signed-in assignments): `/reviewer`

Conflict-of-interest recusal controls are still under construction — if you have
a conflict, stop and tell the organizer.

Access to one event does not grant access to another.

## Score a proposal

Read the complete proposal and apply the organizer's published rubric
consistently. The scoring form asks about relevance, clarity, speaker
credibility, and overall quality. Use reviewer notes only for review-related
information, and avoid copying confidential proposal content into external tools
or public channels.

If a score was submitted in error, contact the organizer rather than creating a
second account or attempting to bypass duplicate-score protection.

**Approval is organizer-only.** Reviewers score; only organizers accept or
decline talks.

## Conflicts and confidentiality

If you know the submitter, helped prepare the proposal, or have another
conflict, stop and ask the organizer how to recuse.

Treat unpublished proposals, reviewer notes, scores, and committee decisions as
confidential. Public speaker and schedule pages contain only information the
organizer has chosen to publish.

## Access problems

- Expired or revoked link: ask the organizer to re-invite you from CFP →
  Reviewers.
- Already used link: open `/events/<event-slug>/reviewer` if your session is
  still valid, or request a re-invite.
- Signed in but no queue: you are not assigned as a non-removed CFP reviewer
  for any event. Ask the organizer to add your email.

Do not request broader organizer permissions as a workaround.

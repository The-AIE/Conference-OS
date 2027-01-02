# Program, CFP, and content how-to

This chapter explains how organizers collect proposals, run independent CFP
review, make decisions, build and publish the schedule, prepare speaker assets,
operate virtual and offsite sessions, moderate session reviews, and publish a
recap. Public speaker and reviewer instructions live in the
[speaker guide](./speaker.md) and [reviewer guide](./reviewer.md).

![ConferenceOS organizer schedule](../../public/help/images/1.0/organizer-schedule.jpg)

_Figure 1 — The schedule workspace combines draft/published state, automated
checks, and board/list tools for assigning sessions to rooms and times._

## Understand how the program workflow works

The program moves through distinct records and decisions:

1. A speaker submits a proposal through the public CFP.
2. Event-scoped reviewers score or recuse from proposals.
3. An organizer accepts, declines, or waitlists each proposal.
4. Accepted content becomes schedulable sessions.
5. The organizer assigns time and room, resolves conflicts, and publishes.
6. Speaker assets, reviews, pull quotes, recordings, and recap content are
   managed around the published session.

Review scores support the organizer's decision; they never publish, accept, or
decline a proposal automatically.

## Configure and open the CFP

**Before you start:** decide the submission window, themes, session formats,
audience levels, required fields, review rubric, decision date, and speaker
contact channel.

1. Open **Program → CFP** in the event workspace.
2. Configure the public instructions, open and close dates, formats, tracks,
   levels, and rubric used by the event.
3. Keep the CFP closed until the public copy and required fields are complete.
4. Open `/events/<event-slug>/cfp` signed out and submit an organizer-approved
   test proposal.
5. Confirm the proposal appears in the correct event's CFP queue.
6. Remove or clearly label test data before announcing the CFP.

**Expected result:** the public form accepts submissions only while the CFP is
available, and every submission remains scoped to the event. Closing the CFP
stops new submissions; it does not delete existing proposals.

When Beehiiv is the deployment email provider, a new proposal also adds the
submitter to that publication. The tag defaults to "{event start year}
Speaker Submissions" (the year of the event start, in the event timezone).
Override the list on the event **ESP** page under **CFP submission tags**
(comma-separated). Leave it blank to keep the default. A Beehiiv failure
does not reject the proposal. The form tells the speaker they will receive
speaker-program email about the event. There is no separate checkbox.

## Invite and manage reviewers

1. In **CFP → Reviewers**, add the reviewer's email and optional name.
2. Send the invitation. When Resend is configured, ConferenceOS emails a signed
   magic link. Without email delivery, the assignment can exist but the
   organizer must use an approved delivery path.
3. Ask the reviewer to confirm the event before claiming the link.
4. Monitor assignment and scoring progress without exposing other reviewers'
   private notes unnecessarily.
5. Re-invite only when a token needs to be regenerated. Remove a reviewer to
   revoke access and invalidate outstanding tokens.

The magic link is personal, expiring, and event-scoped. Reviewer access does
not grant the organizer workspace, and reviewers cannot make CFP decisions.

## Review conflicts of interest and scores

1. Open a proposal's review detail.
2. Review aggregate scores, written feedback, and active recusals.
3. Exclude recused reviews from decision reasoning; ConferenceOS also excludes
   them from score aggregates.
4. Reassign work when a reviewer has a conflict.
5. Clear a mistaken recusal only as an organizer and add a short audit note
   when useful.

Do not ask a reviewer to work around conflict controls with another account.
Unpublished proposals, scores, notes, recusal reasons, and decisions remain
confidential.

## Make and communicate CFP decisions

1. Confirm the proposal, speaker, scores, conflicts, capacity, track fit, and
   session-format requirements.
2. Choose **Accept**, **Waitlist**, or **Decline** in the organizer CFP detail.
3. Preview any decision message and verify the recipient and event.
4. Save the decision once and read back the new state.
5. If external email is enabled, verify provider delivery evidence rather than
   assuming the saved decision means the message arrived.

**Expected result:** the proposal records an organizer decision. Acceptance
does not publish a speaker or session until the schedule and public records are
prepared.

Accept, decline, and waitlist decisions made through the organizer workspace or
MCP appear in the event activity feed with the caller's attribution. Repeating
the same decision does not add another feed entry or resend a successful email.
MCP callers can set `notify:false` to save the decision without sending email.
An explicit email-provider refusal can be retried by repeating the decision.
If the delivery outcome is unknown, automatic retries stop and the result says:
"Email delivery outcome unknown. Check delivery before taking manual action."
Single and bulk organizer updates display that same warning, including when the
provider accepted the email but its delivery log could not be updated.
Check provider delivery records before arranging any manual follow-up.

## Build the schedule

1. Open **Program → Schedule**.
2. Confirm the event timezone, venue, rooms, and event dates.
3. Create or import the schedulable sessions from accepted content.
4. Assign each session a start time, duration, room, track, and speakers.
5. Use board and list views to find gaps, overlaps, unassigned rooms, and
   speaker conflicts.
6. Run the available schedule checks and resolve each actionable warning.
7. Keep the schedule in draft while it is incomplete.
8. Preview `/events/<event-slug>/schedule` before publishing.

The draft is the organizer work surface. The public schedule remains hidden or
shows a coming-soon state until publication. That coming-soon state links to
the save-the-date signup while the event is `COMING_SOON` or `PUBLISHED`.

### Check published sessions with your staff agent

Ask the program agent, “Which published sessions might double-book a speaker
or room? Suggest a fix without changing the schedule.” Confirm the event ID
and slug. The agent can compare overlapping times, primary speaker names and
room labels using the existing schedule read. It can also flag sessions with
no room or speaker listed.

Open **Program → Schedule** to verify the suggested pairs. Two presenters
can share a name. Check draft sessions and co-presenters separately, then
confirm availability and response deadlines before changing anything. A
partial or empty result does not establish that the schedule is ready.

### Add panelists or co-speakers

A panel or a co-presented talk can list several speakers.

1. Open the session from **Program → Schedule**, or create a new one.
2. Under **Speaker Information**, enter the primary speaker. For a panel this is
   usually the moderator.
3. Select **Add panelist** (for a Panel session) or **Add co-speaker** (for any
   other type) and enter each person's name, plus any title, company, photo
   URL, LinkedIn URL, and bio.
4. Use the up and down arrows to set the order, or the trash icon to remove
   someone.
5. Save the session.

The public schedule, session page, and speaker directory list the primary
speaker first, then the others in the order you set. Each person gets their
own speaker page. A session can have up to 20 co-speakers, and the same person
can't be listed twice.

Submitters can name up to four co-presenters on a CFP proposal. They appear
under **Co-presenters** in the submission's detail in **Program → CFP**, and
reviewers do not see them. When you schedule an accepted co-presented talk, the
submitter and each co-presenter are added to the session's lineup
automatically, submitter first. Add each co-presenter's photo and bio in the
session editor.

When the primary speaker is one of the people in the lineup, a panelist's blank
fields stay blank; they never show the primary speaker's photo, title, or
company. Clearing one of the primary speaker's fields clears it on the public
pages too.

Some imported sessions store a combined name such as "Ada Lovelace & Grace
Hopper" as the primary speaker and list each person separately. The session
form marks that name as a label and keeps it off the public lineup. For these
sessions the primary speaker fields are shared session details, so a listed
person with a blank photo, title, or company shows the session's value
instead. To make one of those people the primary speaker, enter their name
exactly as listed and remove them from the co-speaker list. Entering any other
name adds that person as a new primary speaker.

**Account email** linking (below) applies to the primary speaker. Renaming a
co-speaker to a different person removes any account link that row had, the
same as for the primary speaker.

### Link a speaker to their account

Link a session's speaker to their account so public speaker pages show the
photo, company, job title, bio, and links they keep on their own profile.

1. Open the session from **Program → Schedule**.
2. Under **Speaker Information**, enter the email the speaker signs in with in
   **Account email**, then select **Link**.
3. Read the status line under the buttons. If it says no account has verified
   that email, ask the speaker to sign in with that email and verify it, then
   link again.

The link needs an account that has verified that exact email. An email on a
registration or talk proposal isn't enough, because anyone can type any address
there. Letter case and surrounding spaces don't matter. A speaker linked to a
different account must be unlinked first. Select **Unlink** to show the
imported details again.

The session's speaker list is matched by name. If more than one speaker matches
the name, for example "John A. Smith" and "John B. Smith" for "John Smith",
nothing is linked automatically. Make the names distinct, then link again.

The link belongs to the person, not the session. If you change the session's
speaker name to someone else and save, the link is removed, and public speaker
pages show the new speaker's imported details. Changing only letter case or
spacing keeps the link.

Speakers whose accepted talk proposal is linked to their account are linked
automatically the next time they open their profile, while they're still the
session's speaker. If you change a session's speaker to someone else, the
original proposer isn't linked to that session.

Unlink is temporary for those speakers. Their next profile visit links the
session again. To stop that, change the session's speaker or mark the proposal
as not accepted.

## Publish or update the schedule

1. Reconfirm dates, timezone, room names, track labels, speaker attribution,
   session descriptions, accessibility notes, and virtual links.
2. Publish the schedule from the organizer workspace.
3. Open the public schedule signed out and check list/grid views, filters,
   session detail, and speaker pages.
4. After any later change, verify the affected public session and communicate
   material changes through the event's approved channel.

![Published ConferenceOS schedule](../../public/help/images/1.0/public-schedule.jpg)

_Figure 2 — The public schedule exposes only published sessions and states the
event timezone above the agenda._

**Expected result:** published sessions become visible to attendees. Unpublishing
or moving a session changes the official program; it does not automatically
notify every affected person unless the organizer sends a message.

## Manage offsite activities

Use **Program → Offsite** for receptions, dinners, tours, or other activities
that are related to the event but need separate capacity, location, or
publication controls.

1. Create the activity with a clear public title and description.
2. Set its local start/end time, address or meeting point, capacity, and access
   instructions.
3. Publish only when ownership, transportation, accessibility, and emergency
   contacts are confirmed.
4. Test the offsite detail page signed out.

An offsite activity is not automatically a ticket type or schedule session.
Connect the appropriate registration or communication workflow explicitly.

## Prepare speaker cards and published speaker information

1. Open **Program → Speaker Cards**.
2. Review the speaker name, title, organization, biography, headshot, public
   links, and associated sessions.
3. Correct the organizer record or ask the speaker for approved material.
4. Generate or export only approved cards and confirm that the schedule is in
   the intended publication state.
5. Check the public speaker directory and individual speaker page.

Do not publish private contact information, travel details, reviewer feedback,
or a draft speaker record merely because an asset generator can display it.

## Run link-only virtual sessions

ConferenceOS 1.0 treats virtual delivery as a provider link plus optional
attendance import, not as an embedded player.

1. Create the webinar or meeting in the approved provider.
2. Open **Operations → Virtual** for the event.
3. Select the scheduled session and keep **Link-only mode** enabled.
4. Add the public registration URL and optional join URL.
5. Test `/events/<event-slug>/virtual/<session-id>` signed out.
6. After the session, add the approved recording URL so the call to action can
   become **Watch recording**.
7. Run an authorized attendance import or sync only when the provider supports
   it, then reconcile imported attendees with registrations.

**Expected result:** attendees see one clear external Register, Join, or Watch
recording action. ConferenceOS does not show an in-app player or public
attendance widgets in link-only mode.

## Moderate session reviews and extract pull quotes

1. Open **Program → Session Reviews** after review collection is enabled.
2. Filter by event/session and inspect the rating and written content.
3. Hide or moderate content that violates event policy or exposes private
   information; preserve the underlying audit trail where the product does so.
4. Open **Program → Pull Quotes** to select approved excerpts for public use.
5. Confirm the quote, attribution, consent or publication basis, and linked
   session before using it in promotion or recap content.

Moderation changes public presentation, not the truth of the original event
record. Never manufacture a quote or imply an unpublished review is public.

## Build and publish the recap

1. Open **Program → Recap** after the event.
2. Generate draft session recaps or newsletter blocks when AI is configured,
   or write the approved copy manually.
3. Fact-check names, claims, session details, links, slides, and recordings.
4. Edit every generated block; generated copy is a draft, not evidence.
5. Publish only sessions and assets the organizer is authorized to release.
6. Open `/events/<event-slug>/recap` signed out and verify the result.

**Expected result:** the public recap assembles only published material. Missing
or private recordings and slides remain unavailable.

## Troubleshoot the program workflow

- **The CFP form is unavailable:** check event and CFP lifecycle dates plus
  public visibility.
- **A reviewer has no queue:** verify the assigned email, event, invitation
  state, and whether the token was used, expired, or revoked.
- **A score is missing from the aggregate:** check for a recusal or removed
  reviewer assignment.
- **An accepted talk is not public:** acceptance is separate from session
  creation, placement, and schedule publication.
- **A session is missing from the public schedule:** verify session publication
  and the schedule's overall publish state.
- **The virtual CTA is wrong:** verify event/session timing and registration,
  join, and recording URLs.
- **A recap contains an error:** unpublish or correct the block, then recheck the
  public page; do not rely on regeneration alone.

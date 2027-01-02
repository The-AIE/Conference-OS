# Speaker guide

ConferenceOS supports public CFP submission and organizer-managed review,
scheduling, speaker cards, slides, and recap material. After a talk is accepted
or confirmed, sign in and open `/speaker` to review that talk.

![ConferenceOS public call for proposals](../../public/help/images/1.0/speaker-cfp.jpg)

_Figure 1 — The CFP page explains the event and presents a staged speaker and
session proposal form._

## Submit a proposal

The landing CFP section, CFP page, Call for Speakers page, and Speakers page
share the event's CFP status. Before the call opens, use the speaker interest
link or form to request a notification. Once the call is closed, or the event
is cancelled, completed, or ended, these surfaces offer neither a submission
nor a speaker-interest action. Event types without a CFP show neither action.
An open call states its closing date when one is configured.

1. Open `/events/<event-slug>/cfp` while the call for proposals is open.
2. Read the event's themes, formats, levels, deadlines, and any example talks.
3. Enter accurate speaker information, biography, organization, and public
   profile links.
4. Describe the session with a clear title, abstract, audience level, format,
   and learning outcome.
5. If you are presenting with others, select **Add a co-presenter** on the
   talk step and enter each person's name (job title, organization, and
   LinkedIn URL are optional). You can list up to four co-presenters. Check
   with them before you add their details.
6. Review every field before submitting and keep the confirmation.

Submit a co-presented talk once, from one presenter's account. Co-presenters
do not need their own submission or account to be considered presenters. The
person who submits remains the contact for the proposal. When an accepted talk
is scheduled, everyone listed is added to the session's speaker lineup;
organizers collect co-presenter biographies and headshots after acceptance.

Choosing first-time speaker hides the past-talk video and slides URL fields,
disables their validation, and excludes those keys from your submission. Your
typed drafts are preserved only while this form remains mounted; refreshing
the page or unmounting the form does not preserve them.

Next to the submit button, the form says that submitting agrees to
speaker-program email about the event. That sentence is the notice. There
is no separate checkbox.

Submit only material you are authorized to present. Do not put confidential
employer information, secrets, attendee data, or private contact information in
the abstract.

## After submission

Organizers review proposals and may accept, decline, or waitlist them.
Reviewers score proposals and organizers make decisions. Contact the organizer
about availability, accessibility, travel, or AV requirements. If your
proposal is read-only, ask the organizer for corrections.

An acceptance email includes a link to `/speaker/respond/<submission-id>` for
that talk. Sign in with the invited email address. When you are the only
presenter and the talk is not linked to another speaker, use that link to
accept or decline. When other presenters are listed or the talk is linked
to another speaker, the link cannot accept or decline that talk. Contact
the organizer. ConferenceOS sends at most one reminder on the third day and one
on the sixth day after that email is sent. It does not send a reminder when
the invitation was not delivered, bounced, or already answered, after the
seven-day deadline, after the event has started, for a demo event, or when
the invitation does not name a single recipient. A missed third-day reminder
is not sent later together with the sixth-day reminder.

Open `/speaker` to see all your proposals, including unclaimed submissions
whose email matches any verified address on your account. Each entry shows
the event, proposal title, status and whether the proposal is eligible for
edits. A submission must be **Submitted** or **Under Review** and the call
for proposals must still be open. Read-only entries explain why. A proposal
can show **Withdrawn** after you decline an invitation or after an organizer
withdraws it. The portal shows the current status without naming who changed it.

If the portal cannot check verified email matches, it warns you and shows
only proposals and talks already linked to your account. If the proposal list
fails to load, you can still use the talk controls that load successfully.
Reload the page to retry either lookup.

Select **Edit proposal** to update your talk, co-presenters, or speaker
profile for that submission. Your email is locked. If a track is no longer
offered, you can keep it, choose another, or select **No preference**.
Selecting **I’m a first-time speaker** skips the past-talk links and leaves
any saved links unchanged. To remove a link, clear it with the box unchecked.

Choose **Save changes**. The form keeps your entries if a field needs fixing
or a newer version exists. If someone else saved first, copy your edits
before selecting **Reload latest version**. Reapply them to the latest
proposal if it is still editable. Changes do not reset any review scores.

**Your talks** shows each accepted or confirmed talk with its readiness
checklist, headshot upload, and response deadline when applicable. After the
call for proposals closes, **Edit session** lets you update the title,
abstract, description, format, level, organizer notes, AV needs, and slides
or video URL for a talk you present, including a session you co-present
when your account is linked on that session. After the talk is scheduled,
you can also upload a PDF, PPTX, KEY, or ODP slides file up to 50 MB.
Rejected or withdrawn talks
stay closed. Proposal editing before the cutoff is unchanged. After the
event has started, the portal no longer offers the invitation response.
Opening the portal does not claim a submission. Claiming still happens on
`/profile`. A talk linked to the wrong session, or a session whose presenter
was replaced, does not pick up that other session's schedule or slides. If
an organizer reassigns your talk, you can no longer update its headshot. The
public speaker directory also stops using your proposal's profile details
for the replacement presenter.

Do not create a second submission or account merely to correct a field unless
the organizer asks you to.

## Published sessions

Acceptance does not make a session public by itself. The organizer must build
and publish the schedule. Check `/events/<event-slug>/schedule` for the public
time, room, speaker attribution, and description, and report discrepancies
before the event.

The speaker portal at `/speaker` shows a readiness checklist for each accepted
or confirmed talk. Both the checklist and the organizer report count slides
only when the current session has a deck and the presenter matches. A sample
deck from your proposal does not count. Organizers can also see no-shows in
the report. They are marked incomplete and hidden from your checklist.

An optional public share-kit link appears on that checklist
only when you are the confirmed presenter and the session is publicly listed
on a released schedule. Private events, draft schedules, unpublished sessions,
and talks assigned to another presenter do not offer that public link, including
when an organizer or admin opens the portal. Opening a share kit for a private
event still follows the existing event unlock rules.

## Assets, slides, and recordings

ConferenceOS includes organizer-managed speaker-card, slide, session, virtual,
and recap tools. After the CFP cutoff, save a slides URL or upload a PDF,
PPTX, KEY, or ODP file from **Edit session** on `/speaker`. Uploaded files
are served through the session slides route. The exact delivery workflow
still varies by event. Use only the links and deadlines provided by the
organizer, and verify whether slides or recordings will be public.

Virtual sessions are link-based by default: the event may send attendees to a
provider registration, join, or recording URL rather than host a player inside
ConferenceOS.

## Privacy and rights

Treat reviewer feedback and unpublished decisions as private. Confirm the
event's recording, distribution, code-of-conduct, and intellectual-property
terms with the organizer before participating.

### Public event speaker previews

An event landing page previews up to eight distinct speakers from that event's
published, non-break sessions within its scheduled dates. Sessions must have a
positive duration. Empty names and names that cannot supply an ASCII letter or
digit for a profile URL are omitted. The preview selects the earliest eligible
appearance, with session and speaker-row IDs breaking ties. Missing snapshot
fields use the earliest populated field across eligible appearances. Explore uses the
same preview to decide whether to offer the speakers destination.

Public event cards and profiles prefer the owned session snapshot, then an owned
CFP submission or linked account for missing fields. Whitespace-only fields count
as missing. A different person's or event's fields are not a fallback. Identity
keys collapse whitespace and fold ASCII and Latin-1 uppercase letters; other
Unicode characters and accents remain distinct. Private, draft, and cancelled
events do not contribute to public speaker previews or profiles.

For sessions without named speaker rows, case and whitespace variants of the
same name share the complete eligible session list on the speaker profile.
That list also includes appearances with a named speaker row matching the same
identity. A stale flat name cannot include a session whose named speakers are
all different people.
Opening that profile through a session link still uses that session's own
snapshot fields.

For a private event, unlock the event before opening a session's speaker share
kit or downloading its card. The unlock applies only to that event. Cards and
share kits require a published session on a published schedule within the event
dates; sharing their URLs does not unlock the event for another visitor.

Profiles opened through an eligible session ID or the speaker slug use the same
trimmed display name from the earliest eligible appearance. Session IDs break
equal-time ties in UTF-8 byte order. Tied lineup positions also use speaker row
IDs in UTF-8 byte order, consistently for session links and speaker slugs. The requested session still owns its snapshot
fields. A combined flat label such as “Ada & Grace” remains distinct from the
individual named rows “Ada” and “Grace”.

When an organizer changes the primary speaker name without sending a co-speaker
list, the existing primary row follows the new name and snapshot in the same
save. Other co-speakers remain in the lineup; the replacement does not inherit
the previous person's account link or row profile fields.

Metadata-only primary speaker edits (title, company, photo, bio, or LinkedIn)
refresh the primary lineup row through both the organizer editor and MCP.
Organizer saves return the complete refreshed lineup so the schedule updates
without a reload.
Without a co-speaker list, saves preserve every retained row's display order,
including imports where the primary is not first. Changing a combined label to
one of its named rows selects that row and keeps the other people. Renaming an
existing primary row to another person already on the lineup is refused; the
whole save is rolled back. Remove the conflicting row before that rename.

Unchanged primary identities remain editable even when an imported lineup contains
legacy duplicate names; metadata refreshes only the intended primary row. A rename
to another person already on the lineup is rejected without saving any part of
the change, and the organizer editor and MCP explain how to resolve the conflict.
This includes a rename from “Alex Rivera” to “Alex R. Rivera” when the latter
already has a lineup row: a middle initial distinguishes these identities.
X handles belong to the session snapshot, so an X-handle-only edit does not rewrite
the lineup. Direct session reads retain all selected lineup rows; speaker identity
and profile display use a separate eligible, deterministic ordering.

Metadata-only edits select the primary row by its strict name identity first.
A similar name with a different middle initial does not claim an unlinked row
or a row linked to another account. When an unchanged primary and a legacy
spelling already share an account link, metadata edits preserve that row's
spelling and order. Other lineup rows keep their profiles and account links.

A middle-initial variant such as “Ada B. Lovelace” remains distinct from
“Ada Lovelace”. Renaming another primary to “Ada Lovelace” preserves the
variant's row, profile, order, and account. A legacy spelling can represent
the departing primary only when both already share the exact account link.
Without that proof, a rename or clear leaves the legacy row untouched.
A proven departing row loses its old profile and account on replacement.

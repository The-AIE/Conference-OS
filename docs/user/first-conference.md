# Run your first conference in ConferenceOS

This walkthrough takes one fictional talk from submission to the published agenda, then checks the registration and event-day handoff. First browse [AI Space Jam in Demo Mode](https://demo.conferenceos.io/demo-preview?event=ai-space-jam) or [watch the narrated walkthrough](../../public/help/media/1.0/conferenceos-demo.mp4). To practice saving changes, use a signed-in organizer on a test installation you control. [Set up an instance](self-hosting.md) if you need one.

## 1. Create a draft event

Open `/organizer/events` and select **Create Event**. Enter a name, stable slug, dates, timezone and format. Keep the event in **Draft**. In the new workspace, open **Operations → Settings** and configure the branding, public page, venue, rooms and policies. Confirm that the header shows the event you intended to edit.

Open `/events/<event-slug>` in a signed-out window. Check that the draft visibility matches your intent and that organizer controls are absent. [Create and configure an event](event-setup-how-to.md#create-an-event).

## 2. Submit and review a test proposal

In **Program → CFP**, configure the submission dates, formats, tracks and review rubric. Use the intended test visibility and CFP window, then open `/events/<event-slug>/cfp` signed out. Submit a fictional talk, such as “Designing for Low Bandwidth,” and confirm it appears in the correct event queue.

Add an authorized reviewer under **CFP → Reviewers** and have them score the proposal. Read the scores and any recusals in the organizer detail, then record **Accept**. Acceptance records a decision. The talk becomes public after you prepare and publish the program. [Configure and review proposals](program-how-to.md#configure-and-open-the-cfp).

## 3. Check the schedule and see what attendees see

Open **Program → Schedule**. Create a session from the accepted content, assign a speaker, room, track, start time and duration, then review schedule findings for overlaps and missing placements. Keep incomplete sessions in draft. When ready, publish the program from the organizer workspace and visit `/events/<event-slug>/schedule` signed out. Find the fictional talk by its track and verify the speaker, room and timezone.

If you move a published session later, check the signed-out result and communicate the change via the event's approved channel. [Build and publish a schedule](program-how-to.md#build-the-schedule).

## 4. Rehearse registration and check-in

Decide where attendees will register. For native checkout, configure the test provider, ticket inventory and sale window. Run a sample registration against the test setup and confirm the resulting record in the organizer workspace. For external ticketing, set the external URL and verify where the public button lands. External orders remain with that provider unless records are brought in through a separate import or entry workflow.

For an approved native test registration, open **Audience → Check-in** or have authorized staff open `/checkin`. Test manual lookup and the QR path with the test ticket, then read back the attendance status. [Practice the registration and check-in workflow](audience-operations-how-to.md#open-registration-and-test-the-complete-journey).

## 5. Verify the public event before sharing

Review branding, dates, venue, speaker attribution, accessibility information, policies and the registration destination signed out on a phone and desktop. Publish the event with the intended visibility, repeat the signed-out checks and remove or clearly label any test records. Confirm which team member owns attendee communications and event-day exceptions.

[Signed-out publishing checklist](event-setup-how-to.md#run-the-signed-out-publishing-check) · [Organizer guide](organizer.md) · [Role guides](README.md)

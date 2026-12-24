# Sponsor invitation grants

A single `EventSponsorRep` row represents an account on one sponsorship.
Its ID survives removal. An invitation claim, the membership change, and
the `sponsor.invitation_granted` system audit entry commit together.
The entry identifies the invitation and rep. The invitation identifies
the issuing organizer and redeemer.

The receipt records whether the rep already had an independent admin role,
a booth role or no active role. An independent admin keeps the original
assignment. A promoted booth rep has null `addedByUserId` while the
invitation grants admin access. The receipt retains the original booth
operator ID solely to restore that role after the final grant ends.
Overlapping invitations carry the same prior role forward. An existing
company binding remains a separate authorization path.

Keep active receipts with their invitations. A missing receipt can look
like a legacy invitation. Removing receipts can prevent the system from
releasing an invitation grant. Before adding retention or redaction
for these system entries, migrate that evidence or explicitly resolve
the affected grants. The system entry holds no contact or ticket data.

## Ending access

When erasure detaches an account from an invitation, it ends that
invitation's grant in the same transaction. The historical invitation
keeps its status. Its account link is cleared, so it cannot keep another
grant alive. The representative row remains for history. Other active
grants and independent assignments survive. The last grant restores the
prior booth role or marks an invitation-only membership removed.

The system records one `sponsor.invitation_released` entry per retired
receipt, keyed by invitation ID. Keep both system entries. Detaching a
previously revoked invitation can release a missed grant, but cannot
reapply an earlier release to a reused representative row.

Contacts belong to the company. Removing the last matching address or
replacing a primary address can revoke invitations across events.
The wizard rolls back the whole edit if it would retire a grant on
another sponsorship or clear a verified company link spanning other
events. Refer these changes to the organizer. Pending links for a removed
address can still be invalidated across events.

## Deployment and rollback

1. Before each installation enables invitation grants, pause issuance,
   redemption, wizard edits, organizer and community contact edits, and
   erasure jobs. Drain in-flight requests, old workers and queued retries.
   Route all of these writes to the compatible build together. Prevent
   old deployments from accepting writes, including through pinned URLs.
2. Retain a promotable build that handles both grant and release receipts.
   Verify in isolation that a fresh portal request loses access after
   contact removal and after erasure, including after wizard completion.
   Confirm independent assignments and booth access survive. Resume writes
   only after every writer uses the same rules.
3. Roll back only to a compatible build while grants remain. An older
   contact writer can revoke an invitation and leave its representative
   active. Portal reads honor the membership directly. Redeploying the
   fixed writer does not repair earlier missed releases.
4. If writers mixed, freeze those writes and affected portal access.
   Reconcile each grant receipt against its release, invitation, current
   sponsorship and representative, including revoked and detached links.
   Use an authorized compatible workflow or reviewed forward fix. Preserve
   independent roles and overlapping grants. Escalate ambiguous history
   for review. Do not edit production rows manually.
5. Before admitting a writer without receipt support, verify every grant
   is resolved, no invitation-only administrator remains and a fresh
   portal request denies each revoked grant. If verification is incomplete,
   keep the compatible build in service and fix forward.

## Requirements for future writers

A direct removal, demotion or independent reassignment must supersede
the active invitations for that rep in the same transaction. Revoke the
affected pending invitations too, so they cannot undo the change. Use
the database clock for removal times. A future organizer action that
revokes an invitation must release its membership in the same transaction,
as contact removal does. Completing the wizard leaves the grant active.

Changing from invitation attribution to staff attribution prevents a stale
invitation from reopening the wizard or removing the staff assignment.
This check cannot detect a removal followed by a re-add with the same
attribution and role. There is no grant version on the retained row.
A demotion without a recorded removal time also provides no cutoff for
older pending invitations. Direct writers must invalidate affected links
before reusing the row. Changing the identity of an operator on an
independent staff assignment alone does not change its source.

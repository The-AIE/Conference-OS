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

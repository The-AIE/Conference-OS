# Users and roles

**Site Admin → Users & roles** (`/organizer/admin/users`) is the one place to
see and change who can manage ConferenceOS. It lists every site admin, every
active event team member, and everyone with MCP access, with one row per
person. Only site admins can open it.

## What each kind of access allows

There are three separate kinds of access, and one person can hold any mix of
them.

| Access         | Applies to                 | What it allows                                                                                                                                                  |
| -------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Site admin     | Every event and the site   | Everything: every event workspace, site settings, all Site Admin tools, and this page                                                                           |
| Event owner    | One event                  | The full organizer workspace for that event: settings, program, CFP review and decisions, reports and exports, and Production Hub tasks                        |
| Event admin    | One event                  | The same permissions as event owner                                                                                                                             |
| Event reviewer | One event                  | CFP review only: the reviewer queue and scoring. No organizer workspace, no CFP decisions, and no reports                                                       |
| MCP access     | Content tools at `/api/mcp` | Content-only event-admin tools for an AI agent, used with the person's own sign-in. System tools such as minting API keys stay on machine API keys only |

A few rules follow from this:

- Only site admins can add or remove event team members, on this page or on an
  event's Team page. An event owner cannot promote themselves or anyone else.
- MCP access is separate from site admin. A site admin without MCP access
  cannot use the MCP tools as a person, and turning MCP access on does not make
  anyone a site admin.
- Prefer an event role. Give site admin only to people who run the whole
  installation.

## Find a person

1. Type part of an email address or name in **Search by email or name**.
2. Choose **Find**.
3. Each match shows their current site, event, and MCP access, with the same
   controls as the main list.

Search covers every account, including people who have no access yet.

## Add an organizer

1. Under **Add organizer**, enter the person's email address.
2. Choose **Access**: an event and role, such as **Example Conf 2027 · Admin**, or
   **Site admin (all events)**.
3. Choose **Add**.

The row appears under **People with access**, and every change is written to
the audit log.

### Add someone who hasn't signed up yet

Event access works before the person has an account. Their row says
**Invited, hasn't signed in yet** until they sign in, and the access applies
automatically when they do.

Use the address they will sign in with. It has to be the verified primary
email on their account. When this page looks people up or saves their access,
it ignores capital letters and spaces around the address, but nothing else, so
`ada.smith@example.com` and `ada_smith@example.com` are different people here.
See [Known limits](#known-limits) for how sign-in matches addresses.

### Make someone a site admin

Site admin needs an existing account. If nobody has signed in with that email
yet, the page says: "They need to sign in once with this email before they can
be a site admin." Ask them to sign in once, then add them again.

Before anything changes, a confirm step spells out the scope: full access to
every event and site settings. If more than one account has verified the same
email, search for the person and use **Make admin** on the right row.

## Change or remove access

- **Change an event role.** Choose **Change** next to the event, pick the new
  role, and choose **Save role**.
- **Remove someone from an event.** Choose **Change**, then **Remove from
  event**, and confirm. The membership is marked removed rather than deleted,
  so its history is kept and you can add the person again later.
- **Revoke site admin.** Choose **Revoke** in the Site column and confirm. You
  cannot revoke your own site admin access, and you cannot revoke the last
  remaining site admin; make someone else a site admin first. Revokes made
  from this page run one at a time, and each checks that you are still a site
  admin before it changes anything. If two site admins revoke each other at
  the same moment, the first goes through and the second changes nothing and
  says so, so the site keeps a site admin. If the identity provider doesn't
  confirm a revoke, the page checks the account again. If it still can't
  tell, the message asks you to check the person's site admin status, the
  audit log records the attempt as unconfirmed (who tried it, and on whom),
  and other site admin removals are paused for up to 15 minutes to give a
  late change time to land. If the identity provider refuses a revoke because
  it is busy, nothing changed: try again in a minute. The pause doesn't rule out a change that lands even
  later; see the known limits below.
- **Turn MCP access on or off.** Use the **On/Off** switch in the MCP column.
  The change takes effect immediately and does not affect normal sign-in.
- **Delete someone from Users & roles.** Choose **Delete** under their name and
  confirm. This removes their site admin, MCP access, and every event role that
  gives them access, including an invitation addressed to their verified
  email when theirs is the only account that has verified it. MCP access is
  always turned off, even if it showed as off, so the message says "MCP access
  is off" rather than that there was nothing to remove. Event roles are checked again when you confirm, so a role someone
  added after the page loaded is removed too. A role addressed to their email
  but linked to a different account is left in place, and so is an
  invitation to an address more than one account has verified, or one Delete
  couldn't confirm still belongs to them (it checks again before removing
  invitations, and again after each removal). An invitation they linked to their own account by signing in
  while Delete ran is theirs, so it is removed either way. When it has gone
  through every role, Delete reads once more and removes any role still
  linked to them, and any invitation at the verified address they have by
  then (if theirs is the only account that has verified it), even if that
  address changed while Delete ran; an invitation that read finds is checked
  again just before it goes. A role it already removed that another
  admin added back meanwhile is not removed again; the message names it as
  added back, or as left in place if it now belongs to another account or
  sits at an address another account has verified. If that last read fails,
  Delete stops there and says so, listing what it already removed; check their
  access on the event Team pages. The message names
  each role left in place beside its address; remove it from
  the event's Team page if it should go. Delete is also the
  quickest way to clear an invitation sent to a mistyped email. If an invitee
  signed in after the page loaded, that role is now linked to their account, so
  it is left in place and named in the message. Their sign-in account,
  registrations, and history are not deleted, and you can add access back
  later. The same rules as **Revoke** apply: you cannot delete yourself or the
  last remaining site admin. That includes an invitation-only row at an address
  you have verified on your own account: Delete refuses it, and refuses
  when it can't check whose address it is. If one part fails, nothing after it is changed,
  the message says what was already removed (or that a removal couldn't be
  confirmed, so check their access or the event's Team page) and lists any
  roles it had already left in place, and the table updates to show what is
  left.

## If the page shows a warning

Site admin and MCP access are stored on each account, so the page reads every
account to find them. It reuses that result for at most five minutes. After
that, the page reads every account again before it shows the list. Changes
made on this page, and **Rescan accounts**, start a fresh read right away.
The five minutes are checked again at the moment the page is shown, so a list
that passes five minutes old while the page loads is marked as possibly out of
date instead of current.

- **Showing access as of a time, and refreshing the account list failed.** The
  saved list was more than five minutes old, and the identity provider did not
  answer when the page tried to refresh it. The page shows the older list with
  the time it was read, so changes since then, such as a site admin granted in
  the identity provider's dashboard, may be missing. Choose **Rescan accounts**
  to try again.
- **This account scan took longer than 5 minutes.** The identity provider
  answered slowly, so accounts read at the start of the scan may have changed
  before it finished. The page shows the list but doesn't treat it as current.
  Choose **Rescan accounts** to check again.
- **This account list is more than 5 minutes old.** The list was current when
  the page started loading, but it passed five minutes old before the page was
  shown, for example while the page looked up event team members. The page
  shows the list but doesn't treat it as current. Choose **Rescan accounts** to
  check again.
- **Account scan exceeded its time budget.** The scan stops after four minutes
  so the page doesn't wait on a slow identity provider, and the list may be
  missing site admins or MCP users. Choose **Rescan accounts** to try again, or
  search for a specific person.
- **The account scan stopped at its safety limit.** The installation has more
  accounts than one scan reads, so the list may be missing site admins or MCP
  users. The page says so instead of presenting a partial list as complete.
  Search for a specific person to check them.
- **The account scan couldn't confirm it read every account.** The identity
  provider returned a page of accounts the scan couldn't check, so the list may
  be missing site admins or MCP users. Choose **Rescan accounts** to try again,
  or search for a specific person.
- **Couldn't read site admins and MCP access.** The identity provider did not
  answer. Event team members still appear; reload to try again.
- **Couldn't look up accounts for event team members.** Some people may show
  as not signed in when they have. Reload to try again.

## Known limits

- Literal email matching covers this page's lookups and changes only. When
  someone signs in, event access is still matched to their email with a
  case-insensitive comparison. Hardening how sign-in resolves event membership
  is being handled separately.
- Each server keeps its own copy of the account list. Right after a change,
  another server can still show its earlier list as current while that list
  is at most five minutes old. The age is checked when the page is shown, not
  only when the list is read, so an older list is always marked as possibly
  out of date.
- Only revokes made from this page (**Revoke** and **Delete**) run one at a
  time. Site admin removed directly in the identity provider's dashboard is
  not checked, so don't remove the last site admin there.
- A revoke that can't be confirmed keeps its turn for up to 15 minutes. A
  confirmed or refused revoke normally gives its turn back at once; if giving
  it back fails, the turn stays taken for the same 15 minutes. A revoke
  started while the turn is taken waits about five seconds. If the turn frees
  up or its 15 minutes run out in that time, the revoke can take it and go
  ahead, unless another waiting revoke takes it first. If it doesn't get the
  turn, it stops with "Try again in a few minutes" and changes nothing, and
  nothing retries it for you. In that case, wait out the 15 minutes, check the
  person's site admin status, then submit the revoke again. This assumes the
  identity provider has applied or dropped the unconfirmed change by then; it
  doesn't promise that, which is why you check first.
- A revoke that is still short of writing a minute after it takes its turn
  (the revocation lease, which it takes once the last-admin check has passed,
  not when you confirm) gives up and changes nothing, so a stalled request
  can't write after another revoke has taken its turn. A write already sent can't be called back: the identity
  provider has no conditional write, so a send that stalls in transit past the
  15-minute pause could still land late.

## Related guides

- [Operations, projects, integrations, and administration](./operations-admin-how-to.md)
- [Running your conference with an AI agent](./using-agents.md)
- [Reviewer guide](./reviewer.md)

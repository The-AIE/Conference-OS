# Runbook: Event visual identity

Audience: conference organizers, and the agents who build surfaces that render
event branding. This explains where an event's colours and fonts come from and
how they are meant to be changed.

> **Status: foundation only.** The columns and the resolver exist and are
> tested. **No surface reads them yet.** Setting an organization-level colour
> today therefore changes nothing a visitor can see. Wiring the public surfaces
> to the resolver is follow-up work tracked in #1049. Everything below
> describes how the cascade behaves once a surface uses it.

Related:

| Item | Role |
| --- | --- |
| `src/lib/event-identity.ts` | The resolver. Every branded surface reads from here |
| `src/lib/visual-templates.ts` | Layout templates (Orbit / Broadside) — structure, not colour |
| #1049 | Speaker Card Studio — the first consumer of resolved identity |
| #834 | The logo cascade this extends |

---

## The idea in one sentence

Set your brand **once on the organization**, and every event you run inherits it
unless that event deliberately says otherwise.

---

## 1. How a colour is chosen

Every identity token resolves in three steps, and stops at the first answer it
finds:

```text
1. This event's own value        →  use it
2. Otherwise, the organization's →  use it
3. Otherwise, a built-in default →  use it
```

**Empty means inherit.** Leaving an event's colour blank is not "no colour" — it
is "use ours". That is deliberate: it makes a consistent look the thing you get
for free, and makes a one-off look the thing you have to ask for.

Clearing a field you previously set is how you go back to inheriting. A field
containing only spaces counts as blank.

### The five tokens

| Token | What it controls | Built-in default |
| --- | --- | --- |
| Primary colour | The dominant brand colour | `#307fe2` |
| Accent colour | Highlights, the one warm mark | `#ef8b39` |
| Dark background | The ground behind dark surfaces | `#0b1426` |
| Font | The display typeface | `geist` |
| Button style | The shape language of buttons | `pill` |

The built-in defaults are the **Launchpad** theme preset — ConferenceOS' own
default look — rather than a second palette invented for this cascade. An
install with nothing configured still looks coherent, but it looks like
ConferenceOS rather than like you, so setting the organization values is worth
doing early.

---

## 2. Where to set them today

**Event colours** — the setup wizard at `/setup` writes an event's own theme
values. Anything you set there is that event's override, and it wins over the
organization.

**Organization defaults** — the columns exist and the resolver reads them, but
**there is no form for them yet**. Until one ships (tracked in #1049), an
organization's defaults are set by whoever seeds or administers the install, not
from the organizer UI. If you are looking for this screen and cannot find it,
you are not missing it — it does not exist yet.

**Layout is separate.** Orbit vs Broadside changes structure — nav weight, hero
shape, how the schedule is laid out. It is chosen per event and is not part of
this cascade. Changing your colours does not change your layout, and vice versa.

---

## 3. Deciding where to put a value

Ask one question: **would a second event you run want this too?**

| Situation | Where it goes |
| --- | --- |
| Your house colours, used every year | Organization |
| Your standard typeface | Organization |
| A one-year anniversary palette | That event |
| A co-branded event with a partner | That event |
| A colour you are only trying out | That event — clear it to revert |

The failure mode worth avoiding is setting the same values on every event
individually. It works, and then year three drifts a shade off, and nothing
catches it because nothing is comparing them.

---

## 4. What will change when you change a colour

Once a surface reads through the resolver, it reads the **resolved** value and
never the raw field — so a change at the organization level will reach every
event that has not overridden that token, including events that already exist.

Two consequences to plan for, both of which apply from the moment a surface is
wired up rather than today:

- **Live surfaces will be retroactive.** A public event page re-renders with the
  new value. If an event is running, that changes what attendees see.
- **Exported files never are.** Anything already generated and downloaded — a
  speaker card PNG, a PDF prospectus — is a snapshot taken with the values at
  export time. Those need regenerating, and #1049 covers detecting stale ones.

If you are mid-event, prefer overriding on the single event rather than editing
the organization.

---

## 5. Checking what an event is actually using

The resolver reports where each value came from — `event`, `organization`, or
`fallback` — alongside the value itself. Any surface can show this, which means
"is this colour inherited or overridden?" is an answerable question rather than
something to guess at by comparing screenshots.

An event where every token resolved to `fallback` has no brand configured at any
level. That is a useful prompt to set the organization up rather than a state to
leave alone.

---

## 6. For agents

- Read identity through `resolveEventIdentity(organization, event)`. Never read
  `Event.theme*` or `Organization.theme*` directly — one place owns the cascade,
  and bypassing it is how two surfaces start disagreeing.
- `identityInputFromRecord()` maps the prefixed Prisma columns onto resolver
  tokens. Do not hand-map.
- The resolver is pure and takes plain objects, so it is callable from a server
  component, a script, or a test without a database.
- Adding a token means: a nullable column on **both** `Event` and
  `Organization`, an entry in `IDENTITY_FALLBACKS`, and a line in `pick()`.
  Adding it to only one table breaks the cascade silently for that token.

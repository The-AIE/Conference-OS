# Decline note templates

Editable templates for kind, specific decline notes. Use after the human has
confirmed the decline set. Prefer the voice your program publishes; edit this
file rather than improvising cold form letters.

**Do not send free-form email from the agent** unless a dedicated send tool is
exposed. For ConferenceOS MCP, accept/decline/waitlist notifications are driven
by `set_cfp_status` (`notify` defaults true). These templates are for human
follow-up, program archives, or future messaging tools.

## Short decline (default)

Subject: Thank you for submitting to {{event_name}}

Hi {{speaker_first_name}},

Thank you for submitting “{{talk_title}}” to {{event_name}}. We received more
strong proposals than we can schedule this year, and we are not able to accept
this session.

{{optional_one_line_specific_reason}}

We appreciate the time you put into the proposal and hope you will consider
joining us as an attendee{{optional_cfp_next_year}}.

— {{program_team_name}}

## Waitlist

Subject: Waitlist update — {{event_name}}

Hi {{speaker_first_name}},

Thank you for submitting “{{talk_title}}”. Your proposal is on our waitlist
while we finalize the schedule. We will contact you if a slot opens; no action
is needed from you right now.

— {{program_team_name}}

## Decline with encouragement (strong near-miss)

Same as short decline, plus:

We found the abstract clear and relevant to {{track_or_theme}}; capacity and
balance across tracks were the limiting factors this round.

## Rules

- Be specific when possible; never invent a false reason.
- Never criticize the speaker personally.
- Do not promise a future accept.
- If COI or policy issues drove the decision, keep legal/HR language to humans.

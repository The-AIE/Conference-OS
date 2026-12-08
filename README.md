# ConferenceOS

ConferenceOS is a self-hosted application for teams that run conferences. It gives the people choosing talks, selling tickets and working the door one place to run the event. Attendees get a public site with the program, speakers and registration. One installation can host several events for the same organization.

[Watch the 69-second tour](public/help/media/1.0/conferenceos-demo.mp4?raw=1) · [Try the read-only organizer demo](https://demo.conferenceos.io/demo-preview?event=ai-space-jam) · [Install locally](#install-locally) · [Run your first conference](docs/user/first-conference.md) · [Product site](https://conferenceos.io)

## Why ConferenceOS exists

Mark Hinkle started ConferenceOS to put what he had learned running conferences into software other organizers could use. Take a problem every program chair knows. Two talks have been accepted, both deserve a slot, and someone has booked them into the same room at the same time. In ConferenceOS the chair can see the conflict on the schedule board, move one talk and publish the corrected agenda. The person walking into the venue can look up the right room on their phone.

ConferenceOS 1.0 is open source under AGPL. See [1.0 release](https://github.com/The-AIE/Conference-OS/releases/tag/v1.0.0) and [changelog](CHANGELOG.md).

## Watch the proposal review and schedule workflow

[![Organizer schedule board with sessions arranged by time and room. Select to open the 69-second narrated demo.](public/help/images/1.0/organizer-schedule.jpg)](public/help/media/1.0/conferenceos-demo.mp4)

[Open or download the narrated demo (69 seconds)](public/help/media/1.0/conferenceos-demo.mp4?raw=1) · [Read the transcript](docs/demo/conferenceos-demo-transcript.md) · [Get WebVTT captions](docs/demo/conferenceos-demo.vtt)

The recording uses fictional AI Space Jam data in read-only Demo Mode. It follows the proposal queue and blind review, then shows the organizer schedule check and the published agenda. The video includes English narration and captions.

## Features

| Who | A job they can finish |
| --- | --- |
| Program chair and reviewers | Open a call for proposals, score submissions against a rubric and publish a multi-track schedule. [Program guide](docs/user/program-how-to.md) |
| Attendees and door staff | An attendee finds a talk and registers. At the door, staff find the registration by name or scan the ticket and record the check-in. [Registration and check-in](docs/user/audience-operations-how-to.md) |
| Sponsor team | Record the benefits promised to a sponsor and track what the team has delivered. [Sponsorship guide](docs/user/crm-partners-support-how-to.md) |

### Blind review and the attendee agenda

| Reviewer workspace | Published schedule |
| --- | --- |
| ![Blind review queue showing proposals and reviewer progress](public/help/images/1.0/reviewer-blind-queue.jpg) | ![Attendee schedule listing session times, rooms and tracks](public/help/images/1.0/public-schedule.jpg) |
| [Configure the CFP and assign reviewers](docs/user/program-how-to.md#configure-and-open-the-cfp) | [Build, check and publish the program](docs/user/program-how-to.md#build-the-schedule) |

## Get started

| If you want to… | Start here |
| --- | --- |
| Evaluate the product | [Visit the project demo](https://demo.conferenceos.io/) or [preview the organizer workspace](https://demo.conferenceos.io/demo-preview?event=ai-space-jam) for fictional AI Space Jam. Choose **Continue to read-only demo** or [see the same event as an attendee](https://demo.conferenceos.io/events/ai-space-jam). |
| Set up a conference | Follow the [first conference walkthrough](docs/user/first-conference.md), then use the [organizer handbook](docs/user/organizer.md) as a reference. |
| Find a guide for your role | The [user handbook](docs/user/README.md) links to guides for reviewers, speakers, attendees, sponsors, staff, volunteers and promoters. |
| Install or upgrade an instance | [Start a local installation](#install-locally). For a shared installation, use the [self-hosting guide](docs/user/self-hosting.md) and [deployment runbook](docs/DEPLOYMENT.md). |
| Integrate your own tooling | See the [REST API guide](docs/api/README.md), [MCP operator guide](docs/user/using-agents.md) and [MCP role and scope reference](docs/MCP-RBAC.md). |
| Work on the code | Start with [contributing](CONTRIBUTING.md), [repository instructions](AGENTS.md) and the [documentation index](docs/README.md). |

## Use the console or connect an assistant

Organizers can run the event in the web console. A compatible assistant connects through MCP to read event data and perform supported writes, such as updating selected session fields. Tools are filtered by the credential's role and scope. Sponsor-record, expense and policy writes preview by default before confirmation. Discover the actions your credential may perform with `tools/list` and follow the [MCP operator guide](docs/user/using-agents.md). Keep ticketing, check-in and broadcast sends in the organizer workflows.

## Install locally

Use Git, the current Node.js 22.x patch release with its bundled npm, and PostgreSQL 16 with its command-line tools. This path starts with an empty local database and ends with the public site running on your machine. It requires no hosted service account. To explore a populated event right away, open the [AI Space Jam sample](https://demo.conferenceos.io/events/ai-space-jam).

**1. Get the code and install the locked dependencies.**

```sh
git clone https://github.com/The-AIE/Conference-OS.git
cd Conference-OS
npm ci
```

**2. Give this installation its own local database.** From an account that administers your local PostgreSQL server, create the application login and a database it owns. The first command prompts for a new password.

```sh
createuser --pwprompt conferenceos_dev
createdb --owner=conferenceos_dev conferenceos_local
```

In the repository root, create a private `.env` file with these three lines. Replace `YOUR_LOCAL_PASSWORD` with the password you chose, URL-encoding any reserved characters. The example assumes PostgreSQL listens on its default local port and uses the repository's fictional database-safety inventory. The [environment reference](.env.example) lists the optional integrations.

```dotenv
DATABASE_URL="postgresql://conferenceos_dev:YOUR_LOCAL_PASSWORD@127.0.0.1:5432/conferenceos_local"
NEXT_PUBLIC_APP_URL="http://localhost:3111"
CONFERENCEOS_DATABASE_IDENTIFIERS='{"orgId":"org-example-00000000","canonicalProductionProject":"example-prod-1234","canonicalPreviewProject":"example-preview-1234","pinnedProject":"example-pinned-1234","demoProductionProject":"example-demo-1234","demoPreviewProject":"example-demo-preview-1234","canonicalProductionEndpoint":"ep-example-prod","pinnedProductionEndpoint":"ep-example-pinned","demoProductionEndpoint":"ep-example-demo","canonicalProductionName":"example-production"}'
```

**3. Apply the schema, check the database and start the app.** Confirm the target is your new local database before running the migrations.

```sh
npx prisma migrate deploy
node --env-file=.env --import tsx scripts/bootstrap.ts
npm run dev -- --hostname 127.0.0.1
```

The bootstrap check should print **Database reachable** and **Schema present (0 events)** on a fresh install. Open [the local homepage](http://localhost:3111). In a second terminal, `curl -fsS http://localhost:3111/api/health` should return `{"ok":true,"status":"healthy"}`.

**4. Create your first draft event.** Add `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` from the same Clerk **development** instance to `.env` and restart the server. Sign in with a test account, then follow the [first admin setup](GETTING_STARTED.md#5-configure-clerk-roles). Open [local organizer events](http://localhost:3111/organizer/events), choose **Create Event** and leave it in **Draft**. The [first conference walkthrough](docs/user/first-conference.md) takes that event through a proposal, a published session and a practice check-in.

If the database check fails, confirm the server is running and that the host, port, login and database name match your local setup. If `/organizer` opens `/setup-required`, check the Clerk key pair and restart. For a live installation, follow the [production setup runbook](docs/runbooks/production-setup.md).

## Ownership and license

Copyright (c) 2026 Mark R. Hinkle. ConferenceOS is licensed under the [GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`).

If you modify the software and let people use your modified version over a network, the license requires you to offer those users the corresponding modified source under the same license (AGPL section 13). Set `NEXT_PUBLIC_SOURCE_CODE_URL` at build time to point the application's public source link at your repository.

Contributions follow the [Developer Certificate of Origin](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). See [trademark policy](TRADEMARKS.md), [third-party notices](NOTICE) and the [operator terms](docs/EULA.md). Report vulnerabilities privately as described in [security policy](SECURITY.md).

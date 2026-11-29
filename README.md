# ConferenceOS

**Run your conference from the first proposal to the last check-in.**

We’re preparing ConferenceOS for public release under the AGPL. It’s built for the people who run conferences and the developers who want to help them.

ConferenceOS brings event sites, calls for proposals, review, multi-track scheduling, registration, sponsorships and onsite operations into one organizer workspace. Attendees use the published event site to find sessions, speakers and tickets. One installation can host multiple events for the same organization.

[Try the organizer demo](https://demo.conferenceos.io/demo-preview?event=ai-space-jam) · [Run your first conference](docs/user/first-conference.md) · [Self-host ConferenceOS](docs/user/self-hosting.md) · [Browse the docs](docs/README.md) · [Contribute to ConferenceOS](CONTRIBUTING.md)

## Watch the proposal review and schedule workflow

[![Organizer schedule board with sessions arranged by time and room. Select to open the 69-second narrated demo.](public/help/images/1.0/organizer-schedule.jpg)](docs/demo/conferenceos-demo.mp4)

[Open or download the narrated demo (69 seconds)](docs/demo/conferenceos-demo.mp4?raw=1) · [Read the transcript](docs/demo/conferenceos-demo-transcript.md) · [Get WebVTT captions](docs/demo/conferenceos-demo.vtt)

The recording uses fictional AI Space Jam data in read-only Demo Mode. It follows the proposal queue and blind review, then shows the organizer schedule check and the published agenda. The video includes English narration and captions.

## What you can do

| Before the event | During the event | After the event |
| --- | --- | --- |
| Publish a branded event site, review proposals against a rubric, build the program, open registration and manage sponsor benefits. | Keep the published agenda current, look up registrations, check attendees in by QR or by name, and track attendance. | Reconcile attendance, review reports and sponsor deliverables, and publish an event recap. |

### Blind review and the attendee agenda

| Reviewer workspace | Published schedule |
| --- | --- |
| ![Blind review queue showing proposals and reviewer progress](public/help/images/1.0/reviewer-blind-queue.jpg) | ![Attendee schedule listing session times, rooms and tracks](public/help/images/1.0/public-schedule.jpg) |
| [Configure the CFP and assign reviewers](docs/user/program-how-to.md#configure-and-open-the-cfp) | [Build, check and publish the program](docs/user/program-how-to.md#build-the-schedule) |

## Get started

| If you want to… | Start here |
| --- | --- |
| Evaluate the product | [Preview the organizer workspace](https://demo.conferenceos.io/demo-preview?event=ai-space-jam) and select **Continue to read-only demo**. You can also [browse the sample as an attendee](https://demo.conferenceos.io/events/ai-space-jam). The demo is read-only and uses fictional data. |
| Set up a conference | Follow the [first conference walkthrough](docs/user/first-conference.md), then use the [organizer handbook](docs/user/organizer.md) as a reference. |
| Find a guide for your role | The [user handbook](docs/user/README.md) links to guides for reviewers, speakers, attendees, sponsors, staff, volunteers and promoters. |
| Install or upgrade an instance | Read the [self-hosting guide](docs/user/self-hosting.md), [local setup](GETTING_STARTED.md) and [deployment runbook](docs/DEPLOYMENT.md). |
| Integrate your own tooling | See the [REST API guide](docs/api/README.md), [MCP operator guide](docs/user/using-agents.md) and [MCP role and scope reference](docs/MCP-RBAC.md). |
| Work on the code | Start with [contributing](CONTRIBUTING.md), [repository instructions](AGENTS.md) and the [documentation index](docs/README.md). |

## Use the console or connect an assistant

Organizers can run the event in the web console. A compatible assistant connects through MCP to read event data and perform supported writes, such as updating selected session fields. Tools are filtered by the credential's role and scope. Sponsor-record, expense and policy writes preview by default before confirmation. Discover the actions your credential may perform with `tools/list` and follow the [MCP operator guide](docs/user/using-agents.md). Keep ticketing, check-in and broadcast sends in the organizer workflows.

## Run locally

Use Node.js 22 and a PostgreSQL database dedicated to development. Start with [local setup](GETTING_STARTED.md) and the [self-hosting guide](docs/user/self-hosting.md). Configure `DATABASE_URL` and `NEXT_PUBLIC_APP_URL` in the local environment file before running the migrations. Sign-in for organizer work requires Clerk. Payments, email and other integrations require their own provider settings.

```bash
npm ci
cp .env.example .env
# Set the local environment values before continuing.
npx prisma migrate deploy
npm run bootstrap
npm run dev
```

Open [http://localhost:3111](http://localhost:3111). The application uses Next.js, React and Prisma on PostgreSQL. The hosted demo is for evaluation. Check [deployment status and requirements](docs/DEPLOYMENT.md) before relying on an instance for a live event.

## Ownership and license

Copyright (c) 2026 Mark R. Hinkle. ConferenceOS is licensed under the [GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`).

If you modify the software and let people use your modified version over a network, the license requires you to offer those users the corresponding modified source under the same license (AGPL section 13). Set `NEXT_PUBLIC_SOURCE_CODE_URL` at build time to point the application's public source link at your repository.

Contributions follow the [Developer Certificate of Origin](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). See [trademark policy](TRADEMARKS.md), [third-party notices](NOTICE) and the [operator terms](docs/EULA.md).

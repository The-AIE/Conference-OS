/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import {
  RegistrationStatus,
  ScholarshipCategory,
  ScholarshipStatus,
  type Prisma,
} from "@prisma/client";
import { prisma } from "@/lib/db";
import { tzDateTime } from "@/lib/format-time";
import { boundReportRows } from "./rows";
import { REPORT_EXPORT_LIMIT, type ReportRow } from "./types";
import { runMarketingAttributionReport } from "@/lib/marketing-attribution-report-server";

export interface RunnerContext {
  eventId: string;
  timezone: string;
  filters: Record<string, string>;
}

export interface RunnerResult {
  rows: ReportRow[];
  truncated: boolean;
}

type Runner = (context: RunnerContext) => Promise<RunnerResult>;

const QUERY_LIMIT = REPORT_EXPORT_LIMIT + 1;

const usd = (cents: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(cents / 100);

const dt = (date: Date | null | undefined, timezone: string) =>
  date ? tzDateTime(date, timezone) : "";

function checkInWhere(value: string | undefined): Prisma.RegistrationWhereInput {
  if (value === "Yes") return { checkInAt: { not: null } };
  if (value === "No") return { checkInAt: null };
  return {};
}

function finalize(
  rows: ReportRow[],
  sourceTruncated = false
): RunnerResult {
  const bounded = boundReportRows(rows);
  return {
    rows: bounded.rows,
    truncated: sourceTruncated || bounded.truncated,
  };
}

const attendees: Runner = async ({ eventId, timezone, filters }) => {
  const registrations = await prisma.registration.findMany({
    where: {
      eventId,
      ...(filters.status
        ? { status: filters.status as RegistrationStatus }
        : {}),
      ...checkInWhere(filters.checkedIn),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      organization: true,
      jobTitle: true,
      status: true,
      checkInAt: true,
      createdAt: true,
      ticketType: { select: { name: true, isVendor: true } },
    },
  });

  return finalize(
    registrations.map((registration) => ({
      __rowId: registration.id,
      __isVendor: registration.ticketType.isVendor === true ? "Yes" : "No",
      firstName: registration.firstName,
      lastName: registration.lastName,
      email: registration.email,
      organization: registration.organization ?? "",
      jobTitle: registration.jobTitle ?? "",
      ticketType: registration.ticketType.name,
      status: registration.status,
      checkedIn: registration.checkInAt ? "Yes" : "No",
      checkInAt: dt(registration.checkInAt, timezone),
      registeredAt: dt(registration.createdAt, timezone),
    })),
    registrations.length > REPORT_EXPORT_LIMIT
  );
};

const ticketSales: Runner = async ({ eventId }) => {
  const [tickets, grouped] = await Promise.all([
    prisma.ticketType.findMany({
      where: { eventId },
      orderBy: [{ price: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: { id: true, name: true, price: true, quantity: true },
    }),
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: { eventId, status: { in: ["CONFIRMED", "CHECKED_IN"] } },
      _count: { _all: true },
    }),
  ]);
  const soldMap = new Map(
    grouped.map((group) => [group.ticketTypeId, group._count._all])
  );

  return finalize(
    tickets.map((ticket) => {
      const sold = soldMap.get(ticket.id) ?? 0;
      const grossFaceValueCents = sold * ticket.price;
      const percentSold =
        ticket.quantity > 0 ? Math.round((sold / ticket.quantity) * 100) : 0;
      return {
        __rowId: ticket.id,
        __grossFaceValueCents: grossFaceValueCents,
        ticketType: ticket.name,
        price: usd(ticket.price),
        sold,
        quantity: ticket.quantity,
        remaining: Math.max(0, ticket.quantity - sold),
        percentSold: `${percentSold}%`,
        grossFaceValue: usd(grossFaceValueCents),
      };
    }),
    tickets.length > REPORT_EXPORT_LIMIT
  );
};

const registrationAnswers: Runner = async ({ eventId, timezone }) => {
  const answers = await prisma.registrationAnswer.findMany({
    where: { registration: { eventId } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: QUERY_LIMIT,
    include: {
      question: { select: { label: true } },
      registration: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
          ticketType: { select: { name: true } },
        },
      },
    },
  });
  return finalize(answers.map((answer) => ({
    __rowId: answer.id,
    firstName: answer.registration.firstName,
    lastName: answer.registration.lastName,
    email: answer.registration.email,
    ticketType: answer.registration.ticketType.name,
    question: answer.question.label,
    answer: Array.isArray(answer.value) ? answer.value.join('; ') : String(answer.value),
    answeredAt: dt(answer.createdAt, timezone),
  })), answers.length > REPORT_EXPORT_LIMIT);
};

const invoices: Runner = async ({ eventId, timezone, filters }) => {
  const list = await prisma.ticketInvoice.findMany({
    where: {
      ticketOrder: { eventId },
      ...(filters.status ? { status: filters.status as 'OUTSTANDING' | 'PAID' | 'VOID' } : {}),
    },
    orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    take: QUERY_LIMIT,
    include: { ticketOrder: true },
  });
  return finalize(list.map((invoice) => ({
    __rowId: invoice.id,
    __amountCents: invoice.amountCents,
    invoice: invoice.number,
    company: invoice.ticketOrder.billingCompany,
    contact: invoice.ticketOrder.billingContactName,
    email: invoice.ticketOrder.billingEmail,
    purchaseOrder: invoice.ticketOrder.purchaseOrderNumber ?? '',
    amount: usd(invoice.amountCents),
    status: invoice.status,
    issuedAt: dt(invoice.issuedAt, timezone),
    dueAt: dt(invoice.dueAt, timezone),
    paidAt: dt(invoice.paidAt, timezone),
  })), list.length > REPORT_EXPORT_LIMIT);
};

const sponsors: Runner = async ({ eventId, filters }) => {
  const list = await prisma.eventSponsor.findMany({
    where: {
      eventId,
      ...(filters.paid ? { paid: filters.paid === "Yes" } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      paid: true,
      boothNumber: true,
      sponsor: {
        select: {
          companyName: true,
          contactName: true,
          contactEmail: true,
          contactPhone: true,
          website: true,
        },
      },
      tier: { select: { name: true, price: true } },
    },
  });

  return finalize(
    list.map((eventSponsor) => ({
      __rowId: eventSponsor.id,
      __committedValueCents: eventSponsor.tier.price,
      company: eventSponsor.sponsor.companyName,
      tier: eventSponsor.tier.name,
      value: usd(eventSponsor.tier.price),
      paid: eventSponsor.paid ? "Yes" : "No",
      booth: eventSponsor.boothNumber ?? "",
      contactName: eventSponsor.sponsor.contactName,
      contactEmail: eventSponsor.sponsor.contactEmail,
      contactPhone: eventSponsor.sponsor.contactPhone ?? "",
      website: eventSponsor.sponsor.website ?? "",
    })),
    list.length > REPORT_EXPORT_LIMIT
  );
};

const speakers: Runner = async ({ eventId, timezone, filters }) => {
  const [submissions, sessions] = await Promise.all([
    prisma.cfpSubmission.findMany({
      where: { eventId, status: { in: ["ACCEPTED", "CONFIRMED"] } },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        jobTitle: true,
        organization: true,
        talkTitle: true,
        status: true,
        session: {
          select: {
            title: true,
            startTime: true,
            isPublished: true,
            track: { select: { name: true } },
            room: { select: { name: true } },
          },
        },
      },
    }),
    prisma.session.findMany({
      where: { eventId, cfpSubmission: { is: null } },
      orderBy: [{ startTime: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: {
        id: true,
        title: true,
        speakerName: true,
        speakerTitle: true,
        speakerCompany: true,
        startTime: true,
        isPublished: true,
        track: { select: { name: true } },
        room: { select: { name: true } },
        speakers: {
          orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
          select: { id: true, name: true, title: true, company: true },
        },
      },
    }),
  ]);

  const rows: ReportRow[] = submissions.map((submission) => ({
    __rowId: `cfp:${submission.id}`,
    speaker: `${submission.firstName} ${submission.lastName}`.trim(),
    email: submission.email,
    title: submission.jobTitle ?? "",
    company: submission.organization ?? "",
    session: submission.session?.title ?? submission.talkTitle,
    track: submission.session?.track?.name ?? "",
    room: submission.session?.room?.name ?? "",
    startTime: submission.session
      ? dt(submission.session.startTime, timezone)
      : "",
    status: submission.status,
    published: submission.session?.isPublished ? "Yes" : "No",
  }));

  for (const session of sessions) {
    const people =
      session.speakers.length > 0
        ? session.speakers.map((speaker) => ({
            id: speaker.id,
            name: speaker.name,
            title: speaker.title,
            company: speaker.company,
          }))
        : session.speakerName
          ? [
              {
                id: "primary",
                name: session.speakerName,
                title: session.speakerTitle,
                company: session.speakerCompany,
              },
            ]
          : [];
    for (const person of people) {
      rows.push({
        __rowId: `session:${session.id}:${person.id}`,
        speaker: person.name,
        email: "",
        title: person.title ?? "",
        company: person.company ?? "",
        session: session.title,
        track: session.track?.name ?? "",
        room: session.room?.name ?? "",
        startTime: dt(session.startTime, timezone),
        status: "SCHEDULED",
        published: session.isPublished ? "Yes" : "No",
      });
    }
  }

  const filtered = filters.published
    ? rows.filter((row) => row.published === filters.published)
    : rows;
  return finalize(
    filtered,
    submissions.length > REPORT_EXPORT_LIMIT ||
      sessions.length > REPORT_EXPORT_LIMIT
  );
};

const scholarships: Runner = async ({ eventId, timezone, filters }) => {
  const applications = await prisma.scholarshipApplication.findMany({
    where: {
      eventId,
      ...(filters.status
        ? { status: filters.status as ScholarshipStatus }
        : {}),
      ...(filters.category
        ? { category: filters.category as ScholarshipCategory }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      organization: true,
      category: true,
      status: true,
      careerSituation: true,
      createdAt: true,
    },
  });

  return finalize(
    applications.map((application) => ({
      __rowId: application.id,
      firstName: application.firstName,
      lastName: application.lastName,
      email: application.email,
      organization: application.organization ?? "",
      category: application.category,
      status: application.status,
      careerSituation: application.careerSituation,
      appliedAt: dt(application.createdAt, timezone),
    })),
    applications.length > REPORT_EXPORT_LIMIT
  );
};

const volunteers: Runner = async ({ eventId, timezone, filters }) => {
  const registrations = await prisma.registration.findMany({
    where: {
      eventId,
      ...checkInWhere(filters.checkedIn),
      ticketType: {
        is: {
          OR: [
            { isComped: true },
            { name: { contains: "volunteer", mode: "insensitive" } },
            { name: { contains: "staff", mode: "insensitive" } },
            { name: { contains: "crew", mode: "insensitive" } },
            { name: { contains: "organizer", mode: "insensitive" } },
            { name: { contains: "team", mode: "insensitive" } },
            { name: { contains: "comp", mode: "insensitive" } },
          ],
        },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      organization: true,
      status: true,
      checkInAt: true,
      ticketType: { select: { name: true } },
    },
  });

  return finalize(
    registrations.map((registration) => ({
      __rowId: registration.id,
      firstName: registration.firstName,
      lastName: registration.lastName,
      email: registration.email,
      organization: registration.organization ?? "",
      role: registration.ticketType.name,
      status: registration.status,
      checkedIn: registration.checkInAt ? "Yes" : "No",
      checkInAt: dt(registration.checkInAt, timezone),
    })),
    registrations.length > REPORT_EXPORT_LIMIT
  );
};

const vendors: Runner = async ({ eventId, timezone, filters }) => {
  const registrations = await prisma.registration.findMany({
    where: {
      eventId,
      status: { not: "CANCELLED" },
      ...checkInWhere(filters.checkedIn),
      ticketType: { is: { isVendor: true } },
    },
    orderBy: [{ organization: "asc" }, { lastName: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      organization: true,
      jobTitle: true,
      status: true,
      checkInAt: true,
      ticketType: { select: { name: true } },
    },
  });

  return finalize(
    registrations.map((registration) => ({
      __rowId: registration.id,
      company: registration.organization ?? "",
      firstName: registration.firstName,
      lastName: registration.lastName,
      email: registration.email,
      phone: registration.phone ?? "",
      jobTitle: registration.jobTitle ?? "",
      ticketType: registration.ticketType.name,
      status: registration.status,
      checkedIn: registration.checkInAt ? "Yes" : "No",
      checkInAt: dt(registration.checkInAt, timezone),
    })),
    registrations.length > REPORT_EXPORT_LIMIT
  );
};

const headcount: Runner = async ({ eventId, filters }) => {
  const [tickets, registrationGroups, checkedInGroups] = await Promise.all([
    prisma.ticketType.findMany({
      where: { eventId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: { id: true, name: true, isVendor: true, isVirtual: true },
    }),
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: { eventId, status: { not: "CANCELLED" } },
      _count: { _all: true },
    }),
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        status: { not: "CANCELLED" },
        checkInAt: { not: null },
      },
      _count: { _all: true },
    }),
  ]);
  const registrationMap = new Map(
    registrationGroups.map((group) => [group.ticketTypeId, group._count._all])
  );
  const checkedInMap = new Map(
    checkedInGroups.map((group) => [group.ticketTypeId, group._count._all])
  );

  const rows: ReportRow[] = tickets.map((ticket) => {
    const registered = registrationMap.get(ticket.id) ?? 0;
    const checkedIn = checkedInMap.get(ticket.id) ?? 0;
    const kind =
      ticket.isVendor === true
        ? "Vendor"
        : ticket.isVirtual
          ? "Virtual"
          : "Attendee";
    const rate =
      registered > 0 ? Math.round((checkedIn / registered) * 100) : 0;
    return {
      __rowId: ticket.id,
      class: ticket.name,
      kind,
      registered,
      checkedIn,
      notCheckedIn: Math.max(0, registered - checkedIn),
      checkInRate: `${rate}%`,
    };
  });

  const filtered = filters.kind
    ? rows.filter((row) => row.kind === filters.kind)
    : rows;
  return finalize(filtered, tickets.length > REPORT_EXPORT_LIMIT);
};

const expenses: Runner = async ({ eventId, filters }) => {
  const categories = await prisma.expenseCategory.findMany({
    where: { eventId },
    orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
    include: {
      items: {
        orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
        ...(filters.paid ? { where: { paid: filters.paid === "Yes" } } : {}),
      },
    },
  });
  const rows: ReportRow[] = [];
  let totalBudgeted = 0;
  let totalActual = 0;
  let totalVariance = 0;
  for (const category of categories) {
    let subBudgeted = 0;
    let subActual = 0;
    let subVariance = 0;
    for (const item of category.items) {
      subBudgeted += item.budgetedCents;
      if (item.actualCents != null) {
        subActual += item.actualCents;
        subVariance += item.actualCents - item.budgetedCents;
      }
      rows.push({
        __rowId: item.id,
        category: category.name,
        description: item.description,
        vendor: item.vendor ?? "",
        budgeted: usd(item.budgetedCents),
        actual: item.actualCents == null ? "" : usd(item.actualCents),
        variance:
          item.actualCents == null
            ? ""
            : usd(item.actualCents - item.budgetedCents),
        paid: item.paid ? "Yes" : "No",
        date: item.incurredOn
          ? item.incurredOn.toISOString().slice(0, 10)
          : "",
        notes: item.notes ?? "",
      });
    }
    if (category.items.length > 0) {
      rows.push({
        __rowId: `${category.id}-subtotal`,
        category: category.name,
        description: "Subtotal",
        vendor: "",
        budgeted: usd(subBudgeted),
        actual: usd(subActual),
        variance: usd(subVariance),
        paid: "",
        date: "",
        notes: "",
      });
    }
    totalBudgeted += subBudgeted;
    totalActual += subActual;
    totalVariance += subVariance;
  }
  if (rows.length > 0) {
    rows.push({
      __rowId: "expenses-total",
      category: "TOTAL",
      description: "",
      vendor: "",
      budgeted: usd(totalBudgeted),
      actual: usd(totalActual),
      variance: usd(totalVariance),
      paid: "",
      date: "",
      notes: "",
    });
  }
  return finalize(rows);
};

export const REPORT_RUNNERS: Record<string, Runner> = {
  attendees,
  "ticket-sales": ticketSales,
  "marketing-attribution": runMarketingAttributionReport,
  "registration-answers": registrationAnswers,
  invoices,
  sponsors,
  speakers,
  scholarships,
  volunteers,
  vendors,
  headcount,
  expenses,
};

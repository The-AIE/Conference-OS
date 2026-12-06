'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { UNPAID_ORDER_HOLD_NOTICE } from "@/lib/ticketing/inventory-policy";
import { useState, useMemo } from 'react';
import {
  discountCodeParamError,
  normalizeDiscountCodeParam,
} from '@/lib/partner-discount-code';
import {
  CODE_CHECK_TIMEOUT_MS,
  useLinkedDiscountCode,
  withTimeout,
} from './use-linked-discount-code';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { BadgeScanChoice } from './badge-scan-choice';
import { AlertCircle, CheckCircle, Loader } from 'lucide-react';
import type { EventStatus } from '@prisma/client';
import { applyDiscountCents, formatCentsUsd } from '@/lib/ticket-price';
import {
  validateDiscountCode,
  createRegistration,
  requestInvoiceRegistration,
} from './actions';
import {
  isQuestionVisible,
  questionAppliesToTicket,
  type PublicRegistrationQuestion,
  type RegistrationAnswerInput,
} from '@/lib/registration-questions';
import { utmTouchFromSearchParams } from '@/lib/marketing-attribution';
import { postRegistrationPath } from '@/lib/registration-next-path';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import {
  StripeTestCardHelp,
  StripeTestModeBanner,
} from '@/components/stripe-test-mode';
import {
  formatPublishedTicketRemainingLabel,
  getCapacityAvailabilityMessage,
} from '@/lib/public-availability-messaging';
import { isEventRegistrationClosed } from '@/lib/external-ticket';
import {
  TIER_LADDER_STATUS_LABELS,
  type TierLadderStatus,
} from '@/lib/ticket-tiers';
import { formatTicketRefundTransferDeadline } from '@/lib/ticket-refund-deadline';

type AppliedDiscount = {
  id: string;
  discountPercent: number | null;
  discountAmount: number | null;
};

/**
 * Paid-checkout GET URL. Always includes registrationId and eventSlug so
 * first-time PENDING checkout-initiation still works without a token.
 * Sets `token` only when a non-empty confirmation capability is present.
 */
export function buildPaidCheckoutHref(
  registrationId: string,
  eventSlug: string,
  confirmationToken?: string | null
): string {
  const qs = new URLSearchParams();
  qs.set('registrationId', registrationId);
  qs.set('eventSlug', eventSlug);
  if (typeof confirmationToken === 'string' && confirmationToken.length > 0) {
    qs.set('token', confirmationToken);
  }
  return `/api/checkout?${qs.toString()}`;
}

export interface RegisterEventDTO {
  id: string;
  slug: string;
  name: string;
  startDate: Date;
  endDate: Date;
  timezone: string;
  status: EventStatus;
}

interface RegisterTicketDTO {
  id: string;
  name: string;
  description: string | null;
  price: number;
  quantity: number;
  publishRemainingCount: boolean;
}

interface RegisterClientProps {
  event: RegisterEventDTO;
  ticketTypes: Array<
    RegisterTicketDTO & {
      sold: number;
      held: number;
      remaining: number;
      ladderStatus?: TierLadderStatus;
      purchasable?: boolean;
    }
  >;
  registrationCount: number;
  totalCapacity: number;
  questions: PublicRegistrationQuestion[];
  /**
   * Submit the loaded TERMS updatedAt ISO value, or template for fallback terms, with clickwrap
   * acceptance. The server uses it to reject a stale tab.
   */
  termsDocumentUpdatedAt: string;
}

export default function RegisterClient({
  event,
  ticketTypes,
  registrationCount,
  totalCapacity,
  questions,
  termsDocumentUpdatedAt,
}: RegisterClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const refundDeadlineLabel = formatTicketRefundTransferDeadline(
    event.startDate,
    event.timezone
  );
  const defaultTicketId =
    ticketTypes.find((t) => t.purchasable !== false)?.id ||
    ticketTypes[0]?.id ||
    '';
  const [selectedTicketTypeId, setSelectedTicketTypeId] =
    useState<string>(defaultTicketId);
  // A partner page links here with ?code=…; prefill it and apply it once.
  const [linkCode] = useState(() =>
    normalizeDiscountCodeParam(searchParams.get('code'))
  );
  const [discountCode, setDiscountCode] = useState(linkCode ?? '');
  const [appliedDiscount, setAppliedDiscount] = useState<AppliedDiscount | null>(
    null
  );
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [smsConsent, setSmsConsent] = useState(false);
  /** Keep optional sponsor data-sharing consent unchecked until explicitly selected. */
  const [sponsorDataSharingConsent, setSponsorDataSharingConsent] =
    useState(false);
  /** Badge scans share by default; checked means "don't share on scans". */
  const [badgeScanOptOut, setBadgeScanOptOut] = useState(false);
  /** Keep optional community invitation consent unchecked until explicitly selected. */
  const [communityInviteConsent, setCommunityInviteConsent] = useState(false);
  /** Terms acceptance is required to register and starts unchecked. */
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'card' | 'invoice'>('card');
  const [billingCompany, setBillingCompany] = useState('');
  const [billingContactName, setBillingContactName] = useState('');
  const [billingEmail, setBillingEmail] = useState('');
  const [billingAddress, setBillingAddress] = useState('');
  const [purchaseOrderNumber, setPurchaseOrderNumber] = useState('');
  const [taxId, setTaxId] = useState('');
  const [invoiceRequestKey] = useState(() => crypto.randomUUID());
  const [answers, setAnswers] = useState<RegistrationAnswerInput>({});
  const [error, setError] = useState(
    () =>
      searchParams.get('error') ||
      discountCodeParamError(searchParams.get('code')) ||
      ''
  );
  const [loading, setLoading] = useState(false);
  const [validatingCode, setValidatingCode] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');

  const selectedTicketType = ticketTypes.find(
    (t) => t.id === selectedTicketTypeId
  );
  const capacityAvailability = getCapacityAvailabilityMessage({
    capacity: totalCapacity,
    occupied: registrationCount,
    // Use the same registration-closed predicate as hero copy and ticket actions.
    registrationClosed: isEventRegistrationClosed({
      status: event.status,
      endDate: event.endDate,
    }),
  });

  const calculatePrice = useMemo(() => {
    if (!selectedTicketType) return 0;

    // Use the shared rounding helper so the displayed price matches checkout and the receipt.
    return applyDiscountCents(selectedTicketType.price, appliedDiscount);
  }, [selectedTicketType, appliedDiscount]);

  const priceDisplay = formatCentsUsd(calculatePrice);

  async function handleValidateCode() {
    releaseLinkCode();
    if (!discountCode.trim()) {
      setError('Please enter a discount code');
      return;
    }

    setValidatingCode(true);
    setError('');

    // A thrown or hung check ends the wait, so the person can still register
    // without a code instead of being stuck behind a disabled button.
    let result: Awaited<ReturnType<typeof validateDiscountCode>>;
    try {
      result = await withTimeout(
        validateDiscountCode({ eventId: event.id, code: discountCode.toUpperCase() }),
        CODE_CHECK_TIMEOUT_MS
      );
    } catch {
      result = { error: "We couldn't check that code. Try again, or register without it." };
    }

    setValidatingCode(false);

    if (result.error) {
      setError(result.error);
      setAppliedDiscount(null);
    } else if (result.data) {
      setAppliedDiscount(result.data);
      setSuccessMessage('Discount code applied successfully');
      setTimeout(() => setSuccessMessage(''), 3000);
    }
  }

  // #27: same validation path as typing the code; see the hook for the rules.
  const { pending: linkCodePending, release: releaseLinkCode } =
    useLinkedDiscountCode<AppliedDiscount>({
      linkCode,
      validate: (code) => validateDiscountCode({ eventId: event.id, code }),
      onApplied: setAppliedDiscount,
      onError: setError,
    });

  // Any code check in flight (from the link or from Apply) holds the submit, so
  // nobody is charged full price for clicking before their code lands.
  const codeCheckBusy = linkCodePending || validatingCode;

  function handleRemoveCode() {
    releaseLinkCode();
    setDiscountCode('');
    setAppliedDiscount(null);
    setError('');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Button is disabled while a code is being checked; also guard Enter-key submits.
    if (codeCheckBusy) return;
    setError('');
    setLoading(true);
    const useInvoice = calculatePrice > 0 && paymentMethod === 'invoice';

    if (!firstName.trim() || !lastName.trim() || !email.trim()) {
      setError('Please fill in all required fields');
      setLoading(false);
      return;
    }

    if (!selectedTicketType) {
      setError('Please select a ticket type');
      setLoading(false);
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      setError('Please enter a valid email address');
      setLoading(false);
      return;
    }
    if (smsConsent && !phone.trim()) {
      setError('Enter a mobile number to receive text updates');
      setLoading(false);
      return;
    }

    if (!termsAccepted) {
      setError('You must accept the Terms of Service to register');
      setLoading(false);
      return;
    }

    if (
      useInvoice &&
      (!billingCompany.trim() || !billingContactName.trim() ||
        !billingEmail.trim() || !billingAddress.trim())
    ) {
      setError('Please complete all required billing fields');
      setLoading(false);
      return;
    }

    const registrationInput = {
      eventId: event.id,
      ticketTypeId: selectedTicketType.id,
      discountCodeId: appliedDiscount?.id,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.trim(),
      phone: phone.trim() || undefined,
      smsConsent,
      sponsorDataSharingConsent,
      badgeScanOptOut,
      communityInviteConsent,
      termsAccepted,
      termsDocumentUpdatedAt,
      answers,
      attribution: utmTouchFromSearchParams(searchParams),
    };
    if (useInvoice) {
      const result = await requestInvoiceRegistration({
          ...registrationInput,
          requestKey: invoiceRequestKey,
          billingCompany,
          billingContactName,
          billingEmail,
          billingAddress,
          purchaseOrderNumber: purchaseOrderNumber || undefined,
          taxId: taxId || undefined,
        });
      setLoading(false);
      if (result.error) {
        setError(result.error);
      } else if (result.data) {
        const invoiceToken = result.data.invoiceToken;
        setSuccessMessage('Invoice created. Opening your invoice...');
        setTimeout(() => {
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- binary PDF download, not a page navigation
          window.location.assign(`/api/invoices/${invoiceToken}/pdf`);
        }, 700);
      }
      return;
    }

    const result = await createRegistration(registrationInput);
    setLoading(false);
    if (result.error) {
      setError(result.error);
    } else if (result.data) {
      if (result.data.status === 'CONFIRMED') {
        // Free tickets proceed without payment. Signed-in registrants may visit the karma step, which skips
        // itself when no actions are enabled; anonymous registrants go to confirmation.
        setSuccessMessage('Registration confirmed! Redirecting...');
        const confirmed = result.data;
        setTimeout(() => {
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- confirmation capabilities require a fresh document
          window.location.assign(
            postRegistrationPath({
              eventSlug: event.slug,
              confirmationToken: confirmed.confirmationToken ?? null,
              registrationId: confirmed.id ?? null,
              offerKarmaStep: confirmed.offerKarmaStep,
            })
          );
        }, 1000);
      } else {
        setSuccessMessage('Registration created. Redirecting to checkout...');
        setTimeout(() => {
          router.push(
            buildPaidCheckoutHref(
              result.data!.id,
              event.slug,
              'confirmationToken' in result.data! &&
                typeof (result.data as { confirmationToken?: string | null })
                  .confirmationToken === 'string'
                ? (result.data as { confirmationToken: string })
                    .confirmationToken
                : null
            )
          );
        }, 1000);
      }
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 py-12 px-4 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-2xl">
        <StripeTestModeBanner />

        {/* Header */}
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-gray-900">{event.name}</h1>
          <p className="mt-2 text-gray-600">Register for this event</p>
          <Link href={`/events/${event.slug}/register/group`} className="mt-3 inline-block text-sm font-semibold text-nebula-700 underline">
            Buying two or more seats? Start a group order
          </Link>
        </div>

        <StripeTestCardHelp />

        {/* Capacity — honest states only (no fake scarcity / N of N) */}
        <div
          className={
            capacityAvailability.state === 'sold-out' ||
            capacityAvailability.state === 'closed'
              ? 'mb-6 rounded-lg border border-red-200 bg-red-50 p-4'
              : capacityAvailability.state === 'limited'
                ? 'mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4'
                : 'mb-6 rounded-lg border border-nebula-200 bg-nebula-50 p-4'
          }
        >
          <p
            className={
              capacityAvailability.state === 'sold-out' ||
              capacityAvailability.state === 'closed'
                ? 'text-sm font-semibold text-red-900'
                : capacityAvailability.state === 'limited'
                  ? 'text-sm font-semibold text-amber-950'
                  : 'text-sm font-semibold text-nebula-900'
            }
          >
            {capacityAvailability.message}
          </p>
        </div>

        {/* Registration Form */}
        <form onSubmit={handleSubmit} className="space-y-6 bg-white rounded-lg shadow p-6">
          {/* Personal Information */}
          <div>
            <h2 className="text-lg font-semibold text-gray-900 mb-4">
              Personal Information
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="register-first-name"
                  className="mb-1 flex items-center gap-1.5 text-sm font-medium text-gray-700"
                >
                  First Name *
                  <FieldHelp fieldKey="register.firstName" label="First Name" />
                </label>
                <input
                  id="register-first-name"
                  name="firstName"
                  type="text"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  aria-describedby={fieldHelpDescribedById('register.firstName')}
                  aria-required="true"
                  autoComplete="given-name"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 placeholder-gray-500 focus:border-nebula-500 focus:outline-none focus:ring-1 focus:ring-nebula-500"
                  placeholder="John"
                  required
                />
              </div>
              <div>
                <label
                  htmlFor="register-last-name"
                  className="mb-1 flex items-center gap-1.5 text-sm font-medium text-gray-700"
                >
                  Last Name *
                  <FieldHelp fieldKey="register.lastName" label="Last Name" />
                </label>
                <input
                  id="register-last-name"
                  name="lastName"
                  type="text"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  aria-describedby={fieldHelpDescribedById('register.lastName')}
                  aria-required="true"
                  autoComplete="family-name"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 placeholder-gray-500 focus:border-nebula-500 focus:outline-none focus:ring-1 focus:ring-nebula-500"
                  placeholder="Doe"
                  required
                />
              </div>
            </div>
            <div className="mt-4">
              <label
                htmlFor="register-email"
                className="mb-1 flex items-center gap-1.5 text-sm font-medium text-gray-700"
              >
                Email *
                <FieldHelp fieldKey="register.email" label="Email" />
              </label>
              <input
                id="register-email"
                name="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-describedby={fieldHelpDescribedById('register.email')}
                aria-required="true"
                autoComplete="email"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 placeholder-gray-500 focus:border-nebula-500 focus:outline-none focus:ring-1 focus:ring-nebula-500"
                placeholder="john@example.com"
                required
              />
            </div>
            <div className="mt-4">
              <label
                htmlFor="registration-phone"
                className="mb-1 flex items-center gap-1.5 text-sm font-medium text-gray-700"
              >
                Mobile Phone (optional)
                <FieldHelp fieldKey="register.phone" label="Mobile Phone" />
              </label>
              <input
                id="registration-phone"
                name="phone"
                type="tel"
                autoComplete="tel"
                maxLength={32}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                aria-describedby={fieldHelpDescribedById('register.phone')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 placeholder-gray-500 focus:border-nebula-500 focus:outline-none focus:ring-1 focus:ring-nebula-500"
                placeholder="(555) 123-4567"
              />
            </div>
            <label className="mt-3 flex items-start gap-2 text-sm text-gray-600">
              <input
                type="checkbox"
                checked={smsConsent}
                onChange={(e) => setSmsConsent(e.target.checked)}
                aria-describedby={fieldHelpDescribedById('register.smsConsent')}
                className="mt-0.5 rounded"
              />
              <span>
                <span className="inline-flex items-center gap-1.5">
                  SMS updates
                  <FieldHelp fieldKey="register.smsConsent" label="SMS consent" />
                </span>
                {' — '}
                By checking this box, I agree to receive recurring automated
                event updates and reminders from {event.name} at the number
                above. Consent is not a condition of purchase. Message frequency
                varies. Message and data rates may apply. Reply STOP to opt out
                or HELP for help. See the{' '}
                <Link
                  href={`/events/${event.slug}/policies`}
                  className="underline hover:text-gray-900"
                >
                  event messaging terms and privacy policies
                </Link>
                .
              </span>
            </label>
            <label className="mt-4 flex items-start gap-2 text-sm text-gray-600">
              <input
                type="checkbox"
                checked={sponsorDataSharingConsent}
                onChange={(e) => setSponsorDataSharingConsent(e.target.checked)}
                className="mt-0.5 rounded"
              />
              <span>
                <span className="font-medium text-gray-700">
                  Share my details with sponsors (optional)
                </span>
                {' — '}
                I agree that {event.name} may share my registration details
                (name, email, organization, and job title) with the event&apos;s
                sponsors for networking and legitimate event-related outreach.
                This choice is optional and does not affect my ticket or event
                access. I can withdraw this consent at any time from the{' '}
                <Link
                  href={`/events/${event.slug}/privacy`}
                  className="underline hover:text-gray-900"
                >
                  event privacy page
                </Link>
                .
              </span>
            </label>
            <BadgeScanChoice
              eventName={event.name}
              eventSlug={event.slug}
              optOut={badgeScanOptOut}
              onOptOutChange={setBadgeScanOptOut}
            />
            <label className="mt-4 flex items-start gap-2 text-sm text-gray-600">
              <input
                type="checkbox"
                checked={communityInviteConsent}
                onChange={(e) => setCommunityInviteConsent(e.target.checked)}
                aria-describedby={fieldHelpDescribedById(
                  'register.communityOptIn'
                )}
                className="mt-0.5 rounded"
              />
              <span>
                <span className="inline-flex items-center gap-1.5 font-medium text-gray-700">
                  Join the community (optional)
                  <FieldHelp
                    fieldKey="register.communityOptIn"
                    label="Community opt-in"
                  />
                </span>
                {' — '}
                I want to receive community messages and invites by email
                (including Beehiiv community invites when the organizer enables
                them). This is optional and not required to register. You can
                change this anytime on the{' '}
                <Link
                  href="/preferences"
                  className="underline hover:text-gray-900"
                >
                  messaging preferences
                </Link>{' '}
                page.
              </span>
            </label>
            <label className="mt-4 flex items-start gap-2 text-sm text-gray-900">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                required
                aria-required="true"
                className="mt-0.5 rounded"
              />
              <span>
                <span className="font-medium">
                  I agree to the{' '}
                  <Link
                    href="/terms"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline hover:text-nebula-700"
                  >
                    Terms of Service
                  </Link>{' '}
                  <span className="text-red-600" aria-hidden="true">
                    *
                  </span>
                </span>
                {' — '}
                <span className="text-gray-600">
                  Required to complete registration. You must accept before
                  purchasing a ticket.
                </span>
              </span>
            </label>
          </div>

          {/* Ticket Selection */}
          <div>
            <h2 className="mb-4 flex items-center gap-1.5 text-lg font-semibold text-gray-900">
              Select Ticket
              <FieldHelp fieldKey="register.ticketType" label="Select Ticket" />
            </h2>
            <div
              className="space-y-2"
              role="radiogroup"
              aria-describedby={fieldHelpDescribedById('register.ticketType')}
            >
              {ticketTypes.map((ticket) => {
                const remainingLabel = formatPublishedTicketRemainingLabel({
                  publishRemainingCount: ticket.publishRemainingCount,
                  remaining: ticket.remaining,
                  quantity: ticket.quantity,
                });
                const purchasable = ticket.purchasable !== false;
                const status = ticket.ladderStatus ?? 'standalone';
                const statusLabel =
                  status === 'standalone' || status === 'active'
                    ? null
                    : TIER_LADDER_STATUS_LABELS[status];
                return (
                  <label
                    key={ticket.id}
                    className={`flex items-start gap-3 p-4 rounded-lg border transition-colors ${
                      !purchasable
                        ? 'cursor-not-allowed border-gray-200 bg-gray-50 opacity-80'
                        : selectedTicketTypeId === ticket.id
                          ? 'cursor-pointer border-nebula-500 bg-nebula-50'
                          : 'cursor-pointer border-gray-300 bg-white hover:border-gray-400'
                    }`}
                  >
                    <input
                      type="radio"
                      name="ticket"
                      value={ticket.id}
                      checked={selectedTicketTypeId === ticket.id}
                      disabled={!purchasable}
                      onChange={(e) => {
                        setSelectedTicketTypeId(e.target.value);
                        setAnswers({});
                      }}
                      className="mt-1"
                    />
                    <div className="flex-1">
                      <p className="font-medium text-gray-900">{ticket.name}</p>
                      {ticket.description && (
                        <p className="text-sm text-gray-600 mt-1">
                          {ticket.description}
                        </p>
                      )}
                      {statusLabel ? (
                        <p className="mt-1 text-sm font-medium text-slate-600">
                          {statusLabel}
                        </p>
                      ) : null}
                      <div className="mt-2 flex items-center justify-between gap-3">
                        {purchasable && remainingLabel ? (
                          <p className="text-sm font-medium text-amber-800">
                            {remainingLabel}
                          </p>
                        ) : (
                          <span className="sr-only">
                            {purchasable ? 'Available' : statusLabel ?? 'Unavailable'}
                          </span>
                        )}
                        <p className="text-lg font-semibold text-gray-900">
                          {formatCentsUsd(ticket.price)}
                        </p>
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Registration questions */}
          {questions.some((question) =>
            questionAppliesToTicket(question, selectedTicketTypeId)
          ) && (
            <div>
              <h2 className="mb-4 text-lg font-semibold text-gray-900">Registration questions</h2>
              <div className="space-y-4">
                {questions
                  .filter((question) =>
                    questionAppliesToTicket(question, selectedTicketTypeId) &&
                    isQuestionVisible(question, answers, questions)
                  )
                  .map((question) => {
                    const value = answers[question.id];
                    const setValue = (next: string | string[]) =>
                      setAnswers((current) => ({ ...current, [question.id]: next }));
                    return (
                      <div key={question.id}>
                        <label htmlFor={`question-${question.id}`} className="mb-1 block text-sm font-medium text-gray-700">
                          {question.label}{question.required ? ' *' : ''}
                        </label>
                        {question.helpText && <p className="mb-2 text-sm text-gray-500">{question.helpText}</p>}
                        {question.type === 'TEXTAREA' ? (
                          <textarea id={`question-${question.id}`} required={question.required} rows={3} value={typeof value === 'string' ? value : ''} onChange={(event) => setValue(event.target.value)} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900" />
                        ) : question.type === 'SELECT' ? (
                          <select id={`question-${question.id}`} required={question.required} value={typeof value === 'string' ? value : ''} onChange={(event) => setValue(event.target.value)} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900">
                            <option value="">Select an option</option>
                            {question.options.map((option) => <option key={option} value={option}>{option}</option>)}
                          </select>
                        ) : question.type === 'MULTISELECT' ? (
                          <select id={`question-${question.id}`} multiple required={question.required} value={Array.isArray(value) ? value : []} onChange={(event) => setValue(Array.from(event.target.selectedOptions, (option) => option.value))} className="min-h-28 w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900">
                            {question.options.map((option) => <option key={option} value={option}>{option}</option>)}
                          </select>
                        ) : question.type === 'CHECKBOX' ? (
                          <input id={`question-${question.id}`} type="checkbox" required={question.required} checked={value === 'true'} onChange={(event) => setValue(String(event.target.checked))} className="h-4 w-4 rounded border-gray-300" />
                        ) : (
                          <input id={`question-${question.id}`} type={question.type === 'NUMBER' ? 'number' : question.type === 'DATE' ? 'date' : question.type === 'URL' ? 'url' : 'text'} required={question.required} value={typeof value === 'string' ? value : ''} onChange={(event) => setValue(event.target.value)} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900" />
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {/* Discount Code */}
          <div>
            <h2 className="mb-4 flex items-center gap-1.5 text-lg font-semibold text-gray-900">
              Discount Code (Optional)
              <FieldHelp fieldKey="register.discountCode" label="Discount Code" />
            </h2>
            <div className="flex gap-2">
              <input
                id="register-discount-code"
                type="text"
                value={discountCode}
                onChange={(e) => {
                  releaseLinkCode();
                  setDiscountCode(e.target.value.toUpperCase());
                }}
                placeholder="Enter discount code"
                disabled={appliedDiscount !== null || validatingCode}
                aria-describedby={fieldHelpDescribedById('register.discountCode')}
                className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-gray-900 placeholder-gray-500 focus:border-nebula-500 focus:outline-none focus:ring-1 focus:ring-nebula-500 disabled:bg-gray-100"
              />
              {appliedDiscount ? (
                <button
                  type="button"
                  onClick={handleRemoveCode}
                  className="px-4 py-2 rounded-lg bg-gray-200 text-gray-700 font-medium hover:bg-gray-300 transition-colors"
                >
                  Remove
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleValidateCode}
                  disabled={validatingCode || !discountCode.trim()}
                  className="px-4 py-2 rounded-lg bg-nebula-500 text-white font-medium hover:bg-nebula-600 disabled:bg-gray-400 transition-colors"
                >
                  {validatingCode ? (
                    <Loader className="w-4 h-4 animate-spin" />
                  ) : (
                    'Apply'
                  )}
                </button>
              )}
            </div>
            {appliedDiscount && (
              <div className="mt-2 flex items-center gap-2 text-sm text-green-600 bg-green-50 p-2 rounded">
                <CheckCircle className="w-4 h-4" />
                <span>
                  {appliedDiscount.discountPercent
                    ? `${appliedDiscount.discountPercent}% off`
                    : `${formatCentsUsd(appliedDiscount.discountAmount!)} off`}{' '}
                  applied
                </span>
              </div>
            )}
          </div>

          {/* Price Summary */}
          <div className="rounded-lg bg-gray-50 p-4 border border-gray-200">
            <div className="flex items-center justify-between">
              <p className="text-gray-600">Total Price</p>
              <p className="text-2xl font-bold text-gray-900">{priceDisplay}</p>
            </div>
            {calculatePrice > 0 && (
              <p className="mt-2 text-sm text-gray-500">
                Applicable tax calculated at checkout.
              </p>
            )}
            <p className="mt-2 text-sm text-gray-500">
              By continuing you agree to our{' '}
              <Link href="/refunds" className="underline hover:text-gray-800">
                refund policy
              </Link>
              {refundDeadlineLabel
                ? `. Refunds and transfers are available through ${refundDeadlineLabel}`
                : ''}
              .
            </p>
          </div>

          {calculatePrice > 0 && (
            <div>
              <h2 className="mb-3 flex items-center gap-1.5 text-lg font-semibold text-gray-900">
                Payment method
                <FieldHelp fieldKey="register.paymentMethod" label="Payment method" />
              </h2>
              <div
                className="grid gap-3 sm:grid-cols-2"
                role="radiogroup"
                aria-describedby={fieldHelpDescribedById('register.paymentMethod')}
              >
                <label className="rounded-lg border border-gray-300 p-4 text-gray-900">
                  <input type="radio" name="paymentMethod" checked={paymentMethod === 'card'} onChange={() => setPaymentMethod('card')} className="mr-2" />
                  Pay by card
                </label>
                <label className="rounded-lg border border-gray-300 p-4 text-gray-900">
                  <input type="radio" name="paymentMethod" checked={paymentMethod === 'invoice'} onChange={() => setPaymentMethod('invoice')} className="mr-2" />
                  Request invoice
                </label>
              </div>
            </div>
          )}

          {calculatePrice > 0 && paymentMethod === 'invoice' && (
            <div className="space-y-4 rounded-lg border border-gray-200 p-4">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">Billing details</h2>
                <p className="text-sm text-gray-600">{UNPAID_ORDER_HOLD_NOTICE}</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="register-billing-company" className="mb-1 block text-sm font-medium text-gray-700">
                    Company name <span className="text-red-600" aria-hidden="true">*</span>
                  </label>
                  <input
                    id="register-billing-company"
                    name="billingCompany"
                    required
                    aria-required="true"
                    autoComplete="organization"
                    value={billingCompany}
                    onChange={(e) => setBillingCompany(e.target.value)}
                    placeholder="Company name"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                  />
                </div>
                <div>
                  <label htmlFor="register-billing-contact" className="mb-1 block text-sm font-medium text-gray-700">
                    Billing contact <span className="text-red-600" aria-hidden="true">*</span>
                  </label>
                  <input
                    id="register-billing-contact"
                    name="billingContactName"
                    required
                    aria-required="true"
                    autoComplete="name"
                    value={billingContactName}
                    onChange={(e) => setBillingContactName(e.target.value)}
                    placeholder="Billing contact"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                  />
                </div>
                <div>
                  <label htmlFor="register-billing-email" className="mb-1 block text-sm font-medium text-gray-700">
                    Billing email <span className="text-red-600" aria-hidden="true">*</span>
                  </label>
                  <input
                    id="register-billing-email"
                    name="billingEmail"
                    required
                    aria-required="true"
                    type="email"
                    autoComplete="email"
                    value={billingEmail}
                    onChange={(e) => setBillingEmail(e.target.value)}
                    placeholder="Billing email"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                  />
                </div>
                <div>
                  <label htmlFor="register-po-number" className="mb-1 block text-sm font-medium text-gray-700">
                    Purchase order number
                  </label>
                  <input
                    id="register-po-number"
                    name="purchaseOrderNumber"
                    value={purchaseOrderNumber}
                    onChange={(e) => setPurchaseOrderNumber(e.target.value)}
                    placeholder="PO number (optional)"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="register-tax-id" className="mb-1 block text-sm font-medium text-gray-700">
                    Tax / VAT ID
                  </label>
                  <input
                    id="register-tax-id"
                    name="taxId"
                    value={taxId}
                    onChange={(e) => setTaxId(e.target.value)}
                    placeholder="Tax / VAT ID (optional)"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="register-billing-address" className="mb-1 block text-sm font-medium text-gray-700">
                  Billing address <span className="text-red-600" aria-hidden="true">*</span>
                </label>
                <textarea
                  id="register-billing-address"
                  name="billingAddress"
                  required
                  aria-required="true"
                  autoComplete="street-address"
                  value={billingAddress}
                  onChange={(e) => setBillingAddress(e.target.value)}
                  placeholder="Billing address"
                  rows={3}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900"
                />
              </div>
            </div>
          )}

          {/* Error Message */}
          {error && (
            <div className="flex items-start gap-3 rounded-lg bg-red-50 p-4 border border-red-200">
              <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-red-700">{error}</p>
            </div>
          )}

          {/* Success Message */}
          {successMessage && (
            <div className="flex items-start gap-3 rounded-lg bg-green-50 p-4 border border-green-200">
              <CheckCircle className="w-5 h-5 text-green-600 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-green-700">{successMessage}</p>
            </div>
          )}

          {/* Submit Button */}
          <button
            type="submit"
            disabled={loading || codeCheckBusy}
            className="w-full rounded-lg bg-nebula-500 px-6 py-3 font-semibold text-white hover:bg-nebula-600 disabled:bg-gray-400 transition-colors flex items-center justify-center gap-2"
          >
            {(loading || codeCheckBusy) && <Loader className="w-4 h-4 animate-spin" />}
            {loading ? 'Processing...' : codeCheckBusy ? 'Applying your discount…' : paymentMethod === 'invoice' && calculatePrice > 0 ? 'Request Invoice' : 'Proceed to Checkout'}
          </button>
        </form>
      </div>
    </div>
  );
}

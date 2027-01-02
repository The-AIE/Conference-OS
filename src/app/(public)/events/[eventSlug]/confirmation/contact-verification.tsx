'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Mail, Phone, ShieldAlert } from 'lucide-react';
import {
  getContactVerificationStatusAction,
  resendContactVerificationAction,
  verifyPhoneCodeAction,
} from '../verify/actions';

interface ContactVerificationProps {
  eventSlug: string;
  registrationId: string;
  /** HMAC confirmation token for this registration; never a bare owner id. */
  confirmationToken?: string | null;
  initial: {
    email: string;
    phone: string | null;
    smsConsent: boolean;
    emailVerified: boolean;
    confirmAfterVerification: boolean;
    phoneVerified: boolean;
    resendConfigured: boolean;
    twilioConfigured: boolean;
  };
}

type ChannelState = {
  verified: boolean;
  pending: boolean;
  message: string | null;
  error: string | null;
  sending: boolean;
};

export default function ContactVerification({
  eventSlug,
  registrationId,
  confirmationToken,
  initial,
}: ContactVerificationProps) {
  const [emailState, setEmailState] = useState<ChannelState>({
    verified: initial.emailVerified,
    pending: !initial.emailVerified,
    message: null,
    error: null,
    sending: false,
  });
  const [phoneState, setPhoneState] = useState<ChannelState>({
    verified: initial.phoneVerified,
    pending:
      Boolean(initial.phone) &&
      initial.smsConsent &&
      !initial.phoneVerified,
    message: null,
    error: null,
    sending: false,
  });
  const [phoneCode, setPhoneCode] = useState('');
  const [verifyingPhone, setVerifyingPhone] = useState(false);
  const [resendConfigured, setResendConfigured] = useState(
    initial.resendConfigured
  );
  const [twilioConfigured, setTwilioConfigured] = useState(
    initial.twilioConfigured
  );
  const phoneApplicable = Boolean(initial.phone) && initial.smsConsent;

  const refresh = useCallback(async () => {
    const result = await getContactVerificationStatusAction({
      eventSlug,
      registrationId,
      confirmationToken,
    });
    if (!result.data) return;
    setEmailState((s) => ({
      ...s,
      verified: result.data!.emailVerified,
      pending: result.data!.emailPending,
    }));
    setPhoneState((s) => ({
      ...s,
      verified: result.data!.phoneVerified,
      pending: result.data!.phonePending,
    }));
    setResendConfigured(result.data.resendConfigured);
    setTwilioConfigured(result.data.twilioConfigured);
  }, [eventSlug, registrationId, confirmationToken]);

  // Initial refresh: fetch external verification status; setState only after await.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await getContactVerificationStatusAction({
        eventSlug,
        registrationId,
        confirmationToken,
      });
      if (cancelled || !result.data) return;
      setEmailState((s) => ({
        ...s,
        verified: result.data!.emailVerified,
        pending: result.data!.emailPending,
      }));
      setPhoneState((s) => ({
        ...s,
        verified: result.data!.phoneVerified,
        pending: result.data!.phonePending,
      }));
      setResendConfigured(result.data.resendConfigured);
      setTwilioConfigured(result.data.twilioConfigured);
    })();
    return () => {
      cancelled = true;
    };
  }, [eventSlug, registrationId, confirmationToken]);

  async function resend(channel: 'email' | 'phone') {
    const setState = channel === 'email' ? setEmailState : setPhoneState;
    setState((s) => ({ ...s, sending: true, error: null, message: null }));
    const result = await resendContactVerificationAction({
      eventSlug,
      registrationId,
      channel,
      confirmationToken,
    });
    setState((s) => ({
      ...s,
      sending: false,
      message: result.data?.message ?? null,
      error: result.error ?? null,
    }));
    if (
      result.data?.delivery === 'skipped_unconfigured' ||
      result.data?.delivery === 'failed'
    ) {
      if (channel === 'email') setResendConfigured(false);
      else setTwilioConfigured(false);
    }
    await refresh();
  }

  async function submitPhoneCode(e: React.FormEvent) {
    e.preventDefault();
    if (verifyingPhone) return;
    setVerifyingPhone(true);
    setPhoneState((s) => ({ ...s, error: null, message: null }));
    const result = await verifyPhoneCodeAction({
      eventSlug,
      registrationId,
      code: phoneCode,
      confirmationToken,
    });
    setVerifyingPhone(false);
    if (result.outcome === 'ok' || result.outcome === 'already_verified') {
      setPhoneState((s) => ({
        ...s,
        verified: true,
        pending: false,
        message: result.message,
        error: null,
      }));
      setPhoneCode('');
    } else {
      setPhoneState((s) => ({
        ...s,
        error: result.error || result.message,
        message: null,
      }));
    }
    await refresh();
  }

  return (
    <section
      className="mt-8 rounded-lg border border-nebula-200 bg-white p-6 text-left shadow-sm"
      aria-labelledby="contact-verify-heading"
    >
      <h2
        id="contact-verify-heading"
        className="text-xl font-semibold text-gray-900"
      >
        Verify your contact details
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        Confirming your email (and phone, if you opted in) helps us reach you
        about this event. Registration is complete either way.
      </p>

      <div className="mt-6 space-y-5">
        {/* Email */}
        <div className="rounded-lg border border-gray-200 p-4">
          <div className="flex items-start gap-3">
            <Mail className="mt-0.5 h-5 w-5 shrink-0 text-nebula-600" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium text-gray-900">Email</p>
                {emailState.verified ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-800">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Verified
                  </span>
                ) : (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                    Unverified
                  </span>
                )}
              </div>
              <p className="mt-1 break-all text-sm text-gray-700">
                {initial.email}
              </p>
              {!emailState.verified && (
                <>
                  {!resendConfigured && (
                    <p
                      className="mt-2 flex items-start gap-2 text-sm text-amber-900"
                      role="status"
                    >
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      Email verification is unavailable right now. Contact the
                      event organizer if you need help confirming this address.
                    </p>
                  )}
                  {resendConfigured && (
                    <p className="mt-2 text-sm text-gray-600">
                      {initial.confirmAfterVerification
                        ? 'For a free ticket, verify your email to receive your confirmation message. Use the link in your inbox or request a new one below.'
                        : 'Check your inbox for a verification link or request a new one below.'}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => void resend('email')}
                    disabled={emailState.sending}
                    className="mt-3 inline-flex items-center gap-2 rounded-lg border border-nebula-300 bg-nebula-50 px-3 py-1.5 text-sm font-semibold text-nebula-900 hover:bg-nebula-100 disabled:opacity-60"
                  >
                    {emailState.sending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : null}
                    {emailState.sending ? 'Sending…' : 'Resend verification email'}
                  </button>
                </>
              )}
              {emailState.message && (
                <p className="mt-2 text-sm text-green-800" role="status">
                  {emailState.message}
                </p>
              )}
              {emailState.error && (
                <p className="mt-2 text-sm text-red-800" role="alert">
                  {emailState.error}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Phone */}
        {phoneApplicable && (
          <div className="rounded-lg border border-gray-200 p-4">
            <div className="flex items-start gap-3">
              <Phone className="mt-0.5 h-5 w-5 shrink-0 text-nebula-600" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium text-gray-900">Phone</p>
                  {phoneState.verified ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-800">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Verified
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                      Unverified
                    </span>
                  )}
                </div>
                <p className="mt-1 text-sm text-gray-700">{initial.phone}</p>
                {!phoneState.verified && (
                  <>
                    {!twilioConfigured && (
                      <p
                        className="mt-2 flex items-start gap-2 text-sm text-amber-900"
                        role="status"
                      >
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                        SMS verification is unavailable right now. Contact the
                        event organizer if you need help confirming this number.
                      </p>
                    )}
                    {twilioConfigured && (
                      <p className="mt-2 text-sm text-gray-600">
                        Enter the 6-digit code we texted you, or resend a new
                        code.
                      </p>
                    )}
                    <form
                      onSubmit={(e) => void submitPhoneCode(e)}
                      className="mt-3 flex flex-wrap items-end gap-2"
                    >
                      <label htmlFor="phone-verification-code" className="block text-sm">
                        <span className="sr-only">Verification code</span>
                        <input
                          id="phone-verification-code"
                          name="phoneVerificationCode"
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          pattern="\d{6}"
                          maxLength={6}
                          required
                          aria-required="true"
                          placeholder="6-digit code"
                          value={phoneCode}
                          onChange={(e) =>
                            setPhoneCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          className="w-36 rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm tracking-widest text-gray-900"
                          aria-label="Phone verification code"
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={verifyingPhone || phoneCode.length !== 6}
                        className="inline-flex items-center gap-2 rounded-lg bg-nebula-500 px-3 py-2 text-sm font-semibold text-white hover:bg-nebula-600 disabled:opacity-60"
                      >
                        {verifyingPhone ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : null}
                        Verify phone
                      </button>
                      <button
                        type="button"
                        onClick={() => void resend('phone')}
                        disabled={phoneState.sending}
                        className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60"
                      >
                        {phoneState.sending ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : null}
                        Resend code
                      </button>
                    </form>
                  </>
                )}
                {phoneState.message && (
                  <p className="mt-2 text-sm text-green-800" role="status">
                    {phoneState.message}
                  </p>
                )}
                {phoneState.error && (
                  <p className="mt-2 text-sm text-red-800" role="alert">
                    {phoneState.error}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

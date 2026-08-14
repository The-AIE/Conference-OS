'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useCallback, useEffect, useState } from 'react';

type Props = {
  /** Contact email already authorized for preferences (signed-in or token). */
  email: string;
  /** Preference token when managing via email link (optional). */
  token?: string | null;
  /** Server-side VAPID configured? When false we show a quiet unavailable state. */
  vapidConfigured: boolean;
};

type Status =
  | 'idle'
  | 'unsupported'
  | 'denied'
  | 'subscribed'
  | 'loading'
  | 'error'
  | 'unavailable';

function urlBase64ToUint8Array(base64String: string): BufferSource {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

/** Sync environment capability — derived each render, no setState-in-effect. */
function getEnvironmentStatus(vapidConfigured: boolean): Status {
  if (!vapidConfigured) return 'unavailable';
  if (typeof window === 'undefined') return 'idle';
  if (
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  ) {
    return 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';
  return 'idle';
}

/**
 * Captures a Web Push subscription after the attendee has opted into alerts.
 * Does not prompt on first page load — only when the user clicks Enable.
 *
 * Reality check (B33): push works broadly on Android/desktop; on iOS only for
 * installed PWAs (Safari 16.4+). Always keep email/SMS as fallback.
 */
export function PushEnableButton({
  email,
  token,
  vapidConfigured,
}: Props) {
  const environmentStatus = getEnvironmentStatus(vapidConfigured);
  // Interaction + async subscription discovery override the derived env status.
  const [overrideStatus, setOverrideStatus] = useState<Status | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Discover an existing subscription after mount (setState only after await).
  useEffect(() => {
    if (environmentStatus !== 'idle') return;
    if (typeof window === 'undefined') return;

    let cancelled = false;
    void (async () => {
      try {
        const reg = await navigator.serviceWorker.ready;
        const existing = await reg.pushManager.getSubscription();
        if (!cancelled && existing) setOverrideStatus('subscribed');
      } catch {
        // leave idle
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [environmentStatus, vapidConfigured]);

  const status = overrideStatus ?? environmentStatus;

  const enable = useCallback(async () => {
    setMessage(null);
    setOverrideStatus('loading');
    try {
      const keyRes = await fetch('/api/push/vapid-key', { cache: 'no-store' });
      if (!keyRes.ok) {
        setOverrideStatus('unavailable');
        setMessage('Push is not configured on this server yet.');
        return;
      }
      const keyJson = (await keyRes.json()) as {
        configured?: boolean;
        publicKey?: string;
      };
      if (!keyJson.configured || !keyJson.publicKey) {
        setOverrideStatus('unavailable');
        setMessage('Push is not configured on this server yet.');
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setOverrideStatus('denied');
        setMessage(
          'Notification permission was not granted. You can still use email or SMS alerts.'
        );
        return;
      }

      const reg = await navigator.serviceWorker.ready;
      const subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyJson.publicKey),
      });

      const json = subscription.toJSON();
      const res = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: json.keys,
          expirationTime: json.expirationTime ?? null,
          email,
          token: token ?? undefined,
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setOverrideStatus('error');
        setMessage(body.error || 'Could not save push subscription.');
        return;
      }

      setOverrideStatus('subscribed');
      setMessage('Push notifications enabled for this device.');
    } catch (err) {
      setOverrideStatus('error');
      setMessage(
        err instanceof Error
          ? err.message
          : 'Could not enable push notifications on this device.'
      );
    }
  }, [email, token]);

  const disable = useCallback(async () => {
    setMessage(null);
    setOverrideStatus('loading');
    try {
      const reg = await navigator.serviceWorker.ready;
      const subscription = await reg.pushManager.getSubscription();
      if (subscription) {
        const endpoint = subscription.endpoint;
        await subscription.unsubscribe().catch(() => undefined);
        await fetch('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            endpoint,
            email,
            token: token ?? undefined,
          }),
        }).catch(() => undefined);
      }
      setOverrideStatus('idle');
      setMessage('Push notifications disabled on this device.');
    } catch {
      setOverrideStatus('error');
      setMessage('Could not disable push on this device.');
    }
  }, [email, token]);

  if (status === 'unavailable') {
    return (
      <p className="text-sm text-white/55">
        Web push is not configured on this environment yet. Email and SMS still
        work when those providers are set up.
      </p>
    );
  }

  if (status === 'unsupported') {
    return (
      <p className="text-sm text-white/55">
        This browser does not support web push. On iPhone/iPad, install the app
        to your Home Screen first (Safari 16.4+), then return here. Otherwise
        keep email or SMS alerts on.
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {status === 'denied' ? (
        <p className="text-sm text-amber-200/90">
          Notifications are blocked in browser settings. You can still use email
          or SMS for alerts.
        </p>
      ) : null}
      {status === 'subscribed' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-green-200/90">
            Push is enabled on this device.
          </p>
          <button
            type="button"
            onClick={disable}
            className="rounded-md border border-white/20 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/5 disabled:opacity-60"
          >
            Disable on this device
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={enable}
          disabled={status === 'loading' || status === 'denied'}
          className="inline-flex items-center rounded-md bg-rocket-700 px-3 py-2 text-sm font-semibold text-white hover:bg-rocket-600 disabled:opacity-60"
        >
          {status === 'loading' ? 'Working…' : 'Enable push on this device'}
        </button>
      )}
      {message ? (
        <p role="status" className="text-xs text-white/60">
          {message}
        </p>
      ) : null}
      <p className="text-xs leading-relaxed text-white/45">
        Push is a bonus channel — not available on every device. Keep email or
        SMS opted in as a fallback. On iOS, push only works after you add this
        site to your Home Screen.
      </p>
    </div>
  );
}

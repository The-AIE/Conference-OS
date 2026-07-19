# Offline-tolerant check-in

ConferenceOS records every organizer scan in the browser's IndexedDB before it
contacts the server. A scanner that loses venue Wi-Fi can keep accepting QR
codes; the pending queue survives a page refresh or browser restart on that
same device and synchronizes automatically when connectivity returns.

## Operator workflow

1. Sign in and open the event's **Check-in** screen while the device has a
   connection. Authentication still requires Clerk and fails closed when Clerk
   is not configured.
2. Scan normally. The status panel shows **Online**, **Offline**, or
   **Synchronizing**, plus pending and conflict counts.
3. When offline, leave the scans in the queue. Do not clear site data or switch
   browsers/devices; IndexedDB belongs to that browser profile on that device.
4. Reconnect. Synchronization starts automatically. **Sync now** is available
   for a manual retry.

The client sends at most 50 scans per batch and keeps draining larger queues.
If a network or server request fails, only that active batch returns to pending;
already accepted batches stay complete.

## Idempotency and duplicate scans

The server, not the browser, enforces idempotency. Each update is event-scoped
and atomically changes only a `CONFIRMED` registration with no check-in time to
`CHECKED_IN`. A duplicate scan, a retry after a lost response, or two scanners
reconciling the same attendee returns `already_checked_in` and does not increase
the checked-in count twice.

Offline capture time is retained as `checkInAt` when it is a valid timestamp
from the last seven days (with five minutes of future clock-skew tolerance).

## Conflict handling

Conflicts remain on the device until a staff member retries or dismisses them.
Neither action silently overrides server state.

| Conflict | Meaning | Staff action |
|---|---|---|
| Cancelled or refunded | Refund/expiration flows represent the registration as `CANCELLED`. Admission is blocked. | Verify payment/ticket status with an organizer. Restore the registration through the normal registration workflow, then choose **Retry**. |
| Pending or group reserved | The seat is not a confirmed attendee registration. | Finish payment/seat assignment first, then retry. |
| Not found | The QR belongs to another event, is malformed, or no longer exists. | Confirm the event and ticket. Do not admit from the offline record alone. |
| Invalid scan | The record has conflicting identifiers, an invalid timestamp, or is older than seven days. | Re-scan the current ticket. |

**Dismiss** removes only the local conflict record. It does not check the person
in or change their registration. An organizer should never use a database edit
or API call to bypass a cancellation/refund conflict at the door.

## API and authentication contract

`POST /api/v1/events/{slug}/checkin` remains compatible with the existing
single-scan body (`qrCode` or `registrationId`) and also accepts:

```json
{
  "scans": [
    {
      "clientScanId": "event:qr:device-record",
      "qrCode": "ticket-qr-value",
      "scannedAt": "2026-07-19T15:30:00.000Z"
    }
  ]
}
```

- External clients must keep using `Authorization: Bearer ...` with the
  `checkin:write` scope. Event-scoped keys cannot check into another event.
- The organizer scanner sends no Bearer header; it must be a same-origin request
  with an authenticated Clerk admin session.
- If any Authorization header is present, ConferenceOS uses only the API-key
  path. Invalid Bearer credentials never fall back to the browser session.
- The endpoint accepts 1–50 items per batch. Results correlate through
  `clientScanId` and report `checked_in`, `already_checked_in`, `conflict`,
  `not_found`, or `invalid`.

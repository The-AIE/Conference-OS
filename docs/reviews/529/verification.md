# Issue #529 verification

Round 5 supersedes the earlier review summaries in this file's history.
The PR body and coordinator result file record the final head and gate results.

| Review concern | Implementation and regression coverage |
|---|---|
| Parent-domain grant | `__Host-cos_consent`, Secure, Path=/, no Domain; old choices ignored. Parser and browser tests cover old/malformed choices. |
| Pre-consent history | Boolean reset flag on each new acceptance; tracking API mints a fresh visitor and drops old campaign/referral cookies. Registration ignores stored attribution while reset is pending. |
| Ancestor-cookie deletion | Removed collision cleanup; browser test preserves the old generic cookie. |
| Other tabs after withdrawal | Banner observes granted-to-denied transitions and reloads. Browser unit test exercises a remote notification. |
| Referral attribution | Consent gates referral writes, reads, and counting; withdrawal also expires both referral cookies. |
| Operational portals | Shared pathname predicate excludes all seven route families plus event reviewer queues/invitations; rendered tests cover roots, children, scripts, and zero tracking POSTs. |
| Notification channels | One shared channel with subscriber fanout; closes on pagehide/unsubscribe, reopens on pageshow. |
| Duplicate UTM writer | Tracking API owns UTM writes; middleware only expires declined cookies. |
| Removed assertion | E2E explicitly expects first/last UTM Set-Cookie on landing POST; bare subsequent POST remains cookie-free in route tests. |

Full cookie/privacy text, organizer guidance, and banner copy are pinned in tests.
The exact middleware declaration exception retains negative mutation tests.
Refreshed screenshots show the current policy and banner at desktop and mobile widths:
[desktop](consent-desktop.jpg), [mobile](consent-mobile.jpg).

No PR merge, auto-merge, or hosted-check wait is performed by this lane.

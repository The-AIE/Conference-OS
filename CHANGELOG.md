# Changelog

## Unreleased

- CFP proposals can name up to four co-presenters (name, plus optional job
  title, organization, and LinkedIn URL). Organizers see them on the submission,
  and scheduling an accepted co-presented talk adds the whole lineup to the
  session. Adds the nullable `CfpSubmission.coPresentersJson` column.
- **Self-hosted reverse-proxy upgrade:** `X-Forwarded-Host` and
  `X-Forwarded-Proto` are now ignored unless running on Vercel or configured with
  a positive `TRUSTED_PROXY_HOPS`. With the default `TRUSTED_PROXY_HOPS=0`, an
  nginx/Caddy/ALB installation whose public host exists only in
  `X-Forwarded-Host` can lose custom-domain routing. TLS termination can also
  leave the derived origin as internal HTTP, so public HTTPS logos cannot match
  CSP `self`. Isolate the origin behind the complete trusted proxy chain, then
  set `TRUSTED_PROXY_HOPS=1` for exactly one proxy, `TRUSTED_PROXY_HOPS=2` for
  exactly two, or the exact positive count for a longer chain. The edge must
  overwrite client-supplied forwarding; subsequent proxies must preserve a
  single public host (including non-default port) and protocol. Each trusted
  proxy must append the real socket peer to `X-Forwarded-For`. Setting the hop
  count does not make a bypassable origin safe. Untrusted forwarding triggers
  one non-fatal configuration warning per process without request data. See
  [self-hosting proxy guidance](docs/user/self-hosting.md#trusted-client-addresses-and-reverse-proxies).
- Check-in access is now assigned per event. After upgrading, existing install-wide
  check-in staff must be assigned to each event by an organizer. Without an active
  assignment, they receive “Not assigned to this event”. Global administrators and
  scoped API keys retain their existing authority.

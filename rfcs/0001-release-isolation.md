# Keep requests on the page's release

## Problem

A second tab changes the shared cookie. A cache can reuse a response across releases even when
the client names its release. After retirement, a stale submission can reach a handler that
interprets its fields differently.

## Decision

- Expose an optional browser client at `@farming-labs/skew/client`. Capture a public build ID
  from the rendered page. Pin same-origin fetches with the router header and explicit asset or
  form action URLs with the query parameter. Never patch global fetch or rewrite HTML.
- Respect the existing header, query, cookie priority. Keep the current fallback by default.
  With `retirement.mutations: "reject"`, a missing pin target on a write returns a non-cacheable
  409 before dispatch. Never retry a write. The app owns recovery and unsaved state.
- For reads, extend Vary with the deployment header, Cookie and Sec-Fetch-Dest. Preserve existing
  fields, wildcards and streams. Prevent shared reuse of documents carrying the pin cookie.
  Caches must honor Vary and the query string. The operator owns origin retention and CDN keys.

## Verification

Use two real HTTP releases and Chromium tabs sharing a cookie. Exercise a cached URL, a lazy
chunk, a form action, and a write after retirement. Check custom names, redirects, rejected writes
with zero handler calls, the default fallback, and a clean install of the packed client.

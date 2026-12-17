# @farming-labs/skew

**Keep an open page on the release that rendered it, with any framework on any host.**

> [!WARNING]
> Early exploration. The API may change before `1.0`.

```sh
npm install @farming-labs/skew
```

```ts
import { createProxy, createSkewRouter } from "@farming-labs/skew";

const releases = new Map([
  ["a1b2c3", createProxy("http://10.0.0.11:3000")],
  ["d4e5f6", createProxy("http://10.0.0.12:3000")],
]);
let current = "d4e5f6";

export const router = createSkewRouter({ current: () => current, releases });
```

`router` takes a Web `Request` and returns a `Response`. Put it in front of the releases you keep
running. It has no dependencies.

## Why

A page that is already open keeps running the JavaScript of the release that rendered it. After
you deploy, it still asks for that release's scripts, data, and actions:

```
            10:00                10:05                  10:06
open tab    loads release A ──────────────────────────  clicks a link
                                                         │ asks for A's chunk
                                                         │ /assets/page-h1a2b3c4.js
server      serves A             you deploy B            │
                                 (A's files are gone) ◄──┘ 404
```

The user sees a link that reloads the whole page instead of navigating, a broken button, or a form
that fails. This is version skew. Vercel handles it with
[Skew Protection](https://vercel.com/docs/skew-protection). This package does the same anywhere
else: the open page keeps talking to A while new visitors get B.

```
old tab fetches data (cookie A)     ──► A
new tab loads a page                ──► B, sets the shared cookie to B
old tab fetches data (cookie B)     ──► B
old tab fetches data (header A)     ──► A, even with cookie B
```

## How it routes

| Request                                                   | Goes to                                                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A page load (`Sec-Fetch-Dest: document`, `GET` or `HEAD`) | `current`, and the response sets `__dpl=<current>`                                                      |
| Anything else, including a form posted without JavaScript | The release its `x-deployment-id` header, `dpl` query parameter, or `__dpl` cookie names, in that order |
| A release you never registered, or deleted                | `current`                                                                                               |

The cookie works without client changes. All tabs share it. To keep a request on A after
another tab opens B, send A's build ID with that request. For example, an app that uses the
default header can make this same-origin request from release A.

```ts
const releaseId = "A"; // Use the ID embedded in this build.
const response = await fetch("/api/orders", {
  headers: { "x-deployment-id": releaseId },
});
```

For assets, use a URL like `/assets/page.js?dpl=A`. These signals apply only to the requests
that carry them. A plain `fetch("/api/orders")` still follows the shared cookie.

## Frameworks

Each row was run in Chromium against two production builds, A and B, behind the router with
`createProxy`. After B went live, an open A tab fetched data, navigated to a page with a new client
chunk, and ran a server mutation: an action, a server function, or a `POST`. All of it reached A, in
the same document. Without the router, the same tab got B's data and B's code at the first step.

| Framework      | Tested  | What it sends                                                    | Setup                                                                                                                            |
| -------------- | ------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Farm.js        | 0.2.11  | `x-farm-deployment-id` with navigations, prefetches, and actions | Build with `FARM_DEPLOYMENT_ID=<id>`, pass `header: "x-farm-deployment-id"`, and set `server: { trustProxy: true }`              |
| Next.js        | 16.5.2  | `x-deployment-id` with navigations, `?dpl=` on its static assets | Set `deploymentId: "<id>"` in `next.config`                                                                                      |
| Nuxt           | 4.7.1   | Nothing; the cookie carries the release                          | None                                                                                                                             |
| SvelteKit      | 3.5.3   | Nothing                                                          | With `adapter-node`, set `ORIGIN=https://example.com`, or `HOST_HEADER=x-forwarded-host` and `PROTOCOL_HEADER=x-forwarded-proto` |
| React Router   | 8.5.5   | Nothing                                                          | With `react-router-serve`, set `allowedActionOrigins: ["example.com"]` in `react-router.config`                                  |
| Astro          | 7.5.2   | Nothing                                                          | None                                                                                                                             |
| TanStack Start | 1.170.1 | Nothing                                                          | None                                                                                                                             |
| SolidStart     | 2.2.5   | Nothing                                                          | None                                                                                                                             |

Key each release by the ID its framework sends. A framework that sends nothing can use any ID.

```ts
// Farm.js
const router = createSkewRouter({
  current: () => current,
  releases,
  header: "x-farm-deployment-id",
});
```

The Farm.js, SvelteKit, and React Router settings let a post through. These frameworks check a
post's `Origin` against the host they think they serve, which behind the router is the release's
own address. Without the setting, Farm.js and SvelteKit answered 403 and React Router 400, so the
release has to read the public host from `X-Forwarded-Host`, as it would behind any reverse proxy.
Next.js reads that header by default; Nuxt has no such check. Astro, TanStack Start, and SolidStart
accept a post whose `Sec-Fetch-Site` is `same-origin`, which browsers send in the same cases as the
`Sec-Fetch-Dest` the router relies on.

Then a second tab loaded B, and the first tab navigated again. Farm.js and Next.js kept it on A,
because their navigation requests named A. The others rely on the cookie, which the second tab
had changed to B: Nuxt, SvelteKit, TanStack Start, and SolidStart got a 404 for A's chunk and
reloaded onto B, React Router reloaded the page it was on, and Astro rendered B's page inside A's
document. See [Limits](#limits).

## Proxy to each release

The router picks a release; each release is a handler. `createProxy(origin)` makes one that
forwards each request to the server at `origin` and returns its response as it is, including
redirects and every `Set-Cookie`:

```ts
releases.set("a1b2c3", createProxy("http://10.0.0.11:3000"));
```

It tells the release about the request as the router's server saw it: the host and scheme of
`request.url` in `X-Forwarded-Host` and `X-Forwarded-Proto`, and the client's address in
`X-Forwarded-For` when the server reports one, as srvx's `request.ip` does. It drops the forwarding
headers a client sent, so a release that trusts them can't be fooled through the router. Behind a
load balancer, start srvx with `trustProxy` so `request.url` and `request.ip` carry the public
values.

It drops hop-by-hop headers both ways and asks the release not to compress, because `fetch` would
decode the body anyway; compress at the router or at the load balancer in front of it.

A plain `fetch` proxy follows redirects by default, so a `303` after a login comes back as the next
page at the wrong URL, without its cookie.

A release can also be any other handler, such as the app's own, if it runs in the same process.

## Run it

```ts
// Node, with srvx
import { serve } from "srvx";
serve({ port: 3000, fetch: router });

// Bun
Bun.serve({ port: 3000, fetch: router });

// Deno
Deno.serve({ port: 3000 }, router);

// Cloudflare Workers
export default { fetch: router };
```

## Deploy a release

1. Build it with an ID, such as the commit SHA, and start it next to the current release.
2. Add it: `releases.set(id, createProxy(origin))`.
3. Make it current. New page loads get it; open pages keep theirs.
4. Later, retire the old one: `releases.delete(oldId)`, then stop it. Its open pages reach
   `current` on their next request, and the framework's own mismatch handling takes over.

`current` and `releases` are read on every request, so change them however you deploy: reload a
file, read a key-value store, or call an admin route you protect.

## API

`createSkewRouter(options)` returns the router. `createProxy(origin)` returns a release that
forwards to `origin`, an `http` or `https` origin with no path.

| Option     | Type                               | Default           | What it is for                                           |
| ---------- | ---------------------------------- | ----------------- | -------------------------------------------------------- |
| `current`  | `() => string`                     | required          | The release a page load gets. Called on every request.   |
| `releases` | `ReadonlyMap<string, SkewRelease>` | required          | The releases still served, by ID. Read on every request. |
| `header`   | `string`                           | `x-deployment-id` | The header a framework sends with its own requests.      |
| `query`    | `string`                           | `dpl`             | The query parameter a framework adds to asset URLs.      |
| `cookie`   | `string`                           | `__dpl`           | The cookie the router sets on each page load.            |

Release IDs are 1 to 200 letters, digits, or `. _ ~ -`, because they travel unencoded in a header, a
query parameter, and a cookie. They are public, so don't put anything secret in one. A request can
only choose among the releases you registered.

## What it does not do

- **Keep old releases running.** You decide how many to keep and for how long.
- **Migrate data.** Every retained release shares your database, sessions, and caches, so a change
  to them has to work for all of them.
- **Vary shared caches.** Put the router in front of any CDN or cache, or add the selected release
  to the cache key.
- **Replace Vercel's Skew Protection.** On Vercel, use the platform's.
- **Proxy WebSockets.** `createProxy` uses `fetch`, which can't upgrade a connection. Route
  WebSocket paths to your releases another way.

## Limits

- All tabs share one cookie. Once another tab loads a newer release, an older tab's requests that
  rely on the cookie alone go there too, and the framework's own handling takes over: usually a
  reload. A header or `?dpl=` keeps them on their release.
- A release gets the client's address only when the router's server reports it, as srvx does.
- A page load always gets `current`.
- Browsers send `Sec-Fetch-Dest` only to HTTPS origins and `localhost`. Over plain HTTP elsewhere,
  no page is pinned and every request reaches `current`.

## License

MIT

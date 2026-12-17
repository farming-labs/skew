# @farming-labs/skew

**Keep an open page on the release that rendered it, with any framework on any host.**

> [!WARNING]
> Early exploration. The API may change before `1.0`.

```sh
npm install @farming-labs/skew
```

```ts
import { createSkewRouter } from "@farming-labs/skew";

const releases = new Map([
  ["a1b2c3", proxyTo("http://10.0.0.11:3000")],
  ["d4e5f6", proxyTo("http://10.0.0.12:3000")],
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
open tab  (cookie says A) ──► router ──► A  (kept running for a while)
new tab   (cookie says B) ──► router ──► B
```

## How it routes

| Request                                                   | Goes to                                                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A page load (`Sec-Fetch-Dest: document`, `GET` or `HEAD`) | `current`, and the response sets `__dpl=<current>`                                                      |
| Anything else, including a form posted without JavaScript | The release its `x-deployment-id` header, `dpl` query parameter, or `__dpl` cookie names, in that order |
| A release you never registered, or deleted                | `current`                                                                                               |

The cookie works with any framework and needs no client changes. A framework that also sends the
release with each request, the way Vercel's Skew Protection expects (`x-deployment-id` or `?dpl=`),
keeps each tab on its own release even after another tab loads a newer one.

## Frameworks

Each row was run in Chromium against two production builds, A and B, behind the router. After B
went live, an open A tab fetched data and navigated to a page with a new client chunk. With the
router it stayed on A in the same document. Without it, every framework below loaded B's code, after
404s for A's chunks, a full reload, or both.

| Framework | Tested | What it sends                                                    | Setup                                                                           |
| --------- | ------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Farm.js   | 0.2.11 | `x-farm-deployment-id` with navigations, prefetches, and actions | Build with `FARM_DEPLOYMENT_ID=<id>`, and pass `header: "x-farm-deployment-id"` |
| Next.js   | 16.5.2 | `x-deployment-id` with navigations, `?dpl=` on its static assets | Set `deploymentId: "<id>"` in `next.config`                                     |
| SvelteKit | 3.5.3  | Nothing; the cookie carries the release                          | None                                                                            |

Key each release by the ID its framework sends. A framework that sends nothing can use any ID.

```ts
// Farm.js
const router = createSkewRouter({
  current: () => current,
  releases,
  header: "x-farm-deployment-id",
});
```

## Proxy to each release

The router picks a release; each release is a handler, usually a proxy to the servers that run it.
With Hono's [proxy helper](https://hono.dev/docs/helpers/proxy), which forwards the method, headers,
and body and drops hop-by-hop headers:

```ts
import { proxy } from "hono/proxy";

const proxyTo = (origin: string) => (request: Request) => {
  const { pathname, search } = new URL(request.url);
  return proxy(origin + pathname + search, request);
};
```

A release can also be the app's own handler, if it runs in the same process.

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
2. Add it: `releases.set(id, proxyTo(origin))`.
3. Make it current. New page loads get it; open pages keep theirs.
4. Later, retire the old one: `releases.delete(oldId)`, then stop it. Its open pages reach
   `current` on their next request, and the framework's own mismatch handling takes over.

`current` and `releases` are read on every request, so change them however you deploy: reload a
file, read a key-value store, or call an admin route you protect.

## Options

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

## Limits

- All tabs share one cookie. Once another tab loads a newer release, an older tab's requests that
  rely on the cookie alone, such as SvelteKit's chunk loads, go there too. A header or `?dpl=` keeps
  them on their release.
- A page load always gets `current`.
- Browsers send `Sec-Fetch-Dest` only to HTTPS origins and `localhost`. Over plain HTTP elsewhere,
  no page is pinned and every request reaches `current`.

## License

MIT

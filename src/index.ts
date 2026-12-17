import { pinNames, releaseId, token } from "./pin.js";

/** One release of the app: a Web handler, usually a proxy to the servers that run it. */
export type SkewRelease = (request: Request) => Response | Promise<Response>;

export interface SkewRouterOptions {
  /**
   * The ID of the release a page load gets. Called on every request, so a deploy switches it by
   * changing what this returns.
   */
  current: () => string;
  /**
   * The releases still served, by ID. Delete one to retire it: its open pages then reach
   * `current`. The map is read on every request.
   */
  releases: ReadonlyMap<string, SkewRelease>;
  /** The header a framework sends with its own requests. Default `x-deployment-id`. */
  header?: string;
  /** The query parameter a framework adds to asset URLs. Default `dpl`. */
  query?: string;
  /** The cookie the router sets on each page load. Default `__dpl`. */
  cookie?: string;
  /** How to handle requests for releases no longer in the map. */
  retirement?: {
    /** "reject" returns 409 for stale writes. "current" keeps the original fallback. */
    mutations: "reject" | "current";
  };
}

/**
 * Send each request to the release that rendered its page, and every page load to `current`.
 *
 * A page load (`Sec-Fetch-Dest: document`, `GET` or `HEAD`) goes to `current` and sets a cookie
 * naming it. Any other request goes to the release its header, query parameter, or cookie names,
 * in that order. An unknown or retired release falls back to `current` unless stale writes are rejected.
 */
export function createSkewRouter(
  options: SkewRouterOptions,
): (request: Request) => Promise<Response> {
  const { current, releases } = options;
  const { header, query } = pinNames(options);
  const mutations = options.retirement === undefined ? "current" : options.retirement?.mutations;
  if (mutations !== "current" && mutations !== "reject") {
    throw new TypeError('Set `retirement.mutations` to "reject" or "current".');
  }
  const cookie = options.cookie ?? "__dpl";
  if (typeof current !== "function") {
    throw new TypeError("Pass `current` as a function that returns the current release ID.");
  }
  if (typeof releases?.get !== "function") {
    throw new TypeError("Pass `releases` as a Map from release ID to handler.");
  }
  if (typeof cookie !== "string" || !token.test(cookie)) {
    throw new TypeError(`Use a valid cookie name for \`cookie\`, not ${JSON.stringify(cookie)}.`);
  }

  return async function route(request) {
    const currentId = current();
    if (typeof currentId !== "string" || !releaseId.test(currentId)) {
      throw new Error(
        `Use 1 to 200 letters, digits, or . _ ~ - for a release ID, not ${JSON.stringify(currentId)}.`,
      );
    }
    const currentRelease = releases.get(currentId);
    if (!currentRelease) {
      throw new Error(
        `The current release ${JSON.stringify(currentId)} is not in \`releases\`. Add it before making it current.`,
      );
    }

    const read = request.method === "GET" || request.method === "HEAD";
    const document = read && request.headers.get("sec-fetch-dest") === "document";
    let release = currentRelease;
    let pinned = false;
    if (!document) {
      // An empty value names no release, so the next signal still counts.
      const pin =
        request.headers.get(header) ||
        new URL(request.url).searchParams.get(query) ||
        readCookie(request.headers.get("cookie"), cookie);
      if (pin) {
        const target = releases.get(pin);
        if (target) {
          release = target;
          pinned = true;
        } else if (mutations === "reject" && !read && request.method !== "OPTIONS") {
          return new Response("This release is unavailable. Save your draft and reload the page.", {
            status: 409,
            headers: { "Cache-Control": "no-store" },
          });
        }
      }
    }
    const response = await release(request);
    if (!read || response.status < 200) return response;

    // Upstream headers can be immutable. Reuse the body stream without buffering it.
    const result = new Response(response.body, response);
    const headers = result.headers;
    const vary = new Set(
      headers
        .get("vary")
        ?.toLowerCase()
        .split(",")
        .map((field) => field.trim()),
    );
    if (!vary.has("*")) {
      for (const field of [header, "Cookie", "Sec-Fetch-Dest"]) {
        if (!vary.has(field.toLowerCase())) {
          headers.append("Vary", field);
          vary.add(field.toLowerCase());
        }
      }
    }
    // Without a registered pin, the same cache key could select another release after a deploy.
    if (
      !pinned &&
      !/(?:^|,)\s*(private|no-store)\s*(?:,|$)/i.test(headers.get("cache-control") ?? "")
    ) {
      headers.set("Cache-Control", "private, no-store");
    }
    if (document) {
      const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
      headers.append(
        "Set-Cookie",
        `${cookie}=${currentId}; Path=/; SameSite=Lax; HttpOnly${secure}`,
      );
    }
    return result;
  };
}

function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator > 0 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

export { createProxy } from "./proxy.js";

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
}

const cookieName = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// IDs travel in a header, a query parameter, and a cookie without encoding.
const releaseId = /^[A-Za-z0-9._~-]{1,200}$/;

/**
 * Send each request to the release that rendered its page, and every page load to `current`.
 *
 * A page load (`Sec-Fetch-Dest: document`, `GET` or `HEAD`) goes to `current` and sets a cookie
 * naming it. Any other request goes to the release its header, query parameter, or cookie names,
 * in that order. An unknown or retired release falls back to `current`, as if there were no pin.
 */
export function createSkewRouter(
  options: SkewRouterOptions,
): (request: Request) => Promise<Response> {
  const { current, releases } = options;
  const header = options.header ?? "x-deployment-id";
  const query = options.query ?? "dpl";
  const cookie = options.cookie ?? "__dpl";
  if (typeof current !== "function") {
    throw new TypeError("Pass `current` as a function that returns the current release ID.");
  }
  if (typeof releases?.get !== "function") {
    throw new TypeError("Pass `releases` as a Map from release ID to handler.");
  }
  if (!cookieName.test(cookie)) {
    throw new TypeError(`Use a valid cookie name for \`cookie\`, not ${JSON.stringify(cookie)}.`);
  }

  return async function route(request) {
    const currentId = current();
    if (!releaseId.test(currentId)) {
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

    const method = request.method;
    if (
      request.headers.get("sec-fetch-dest") === "document" &&
      (method === "GET" || method === "HEAD")
    ) {
      const response = await currentRelease(request);
      const pinned = new Response(response.body, response);
      const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
      pinned.headers.append(
        "Set-Cookie",
        `${cookie}=${currentId}; Path=/; SameSite=Lax; HttpOnly${secure}`,
      );
      return pinned;
    }

    // An empty value names no release, so the next signal still counts.
    const pin =
      request.headers.get(header) ||
      new URL(request.url).searchParams.get(query) ||
      readCookie(request.headers.get("cookie"), cookie);
    const release = (pin && releases.get(pin)) || currentRelease;
    return release(request);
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

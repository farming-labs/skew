import type { SkewRelease } from "./index.js";

// RFC 9110 hop-by-hop headers, plus `proxy-connection`, which some clients still send.
const hopByHop = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

// Headers that tell a server who the client is and which URL it asked for. Any client can send
// them, so they are replaced, never passed on.
const forwarding = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
  "x-real-ip",
];

/**
 * A release served by another server. Each request goes to the same path and query on `origin`,
 * and the release's response comes back as it sent it, redirects included.
 *
 * The release learns the request as the router's server saw it: `X-Forwarded-Host` and
 * `X-Forwarded-Proto` from `request.url`, and `X-Forwarded-For` from `request.ip` when the server
 * reports one, as srvx does. Forwarding headers the client sent are dropped.
 */
export function createProxy(origin: string): SkewRelease {
  const target = parseOrigin(origin);
  if (!target) {
    throw new TypeError(
      `Pass \`origin\` as an http or https origin with no path, such as "http://127.0.0.1:3001", not ${JSON.stringify(origin)}.`,
    );
  }

  return async function proxy(request) {
    const url = new URL(request.url);
    const headers = withoutHopByHop(request.headers);
    // fetch sets Host from the target URL, which a name-based host needs.
    headers.delete("host");
    // fetch decodes a compressed body by itself, so compressing it on the way here is wasted work.
    headers.set("accept-encoding", "identity");
    // The server that received the request has already answered `Expect`, and fetch rejects it.
    headers.delete("expect");
    for (const name of forwarding) headers.delete(name);
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
    const ip = (request as Request & { ip?: unknown }).ip;
    if (typeof ip === "string" && ip) headers.set("x-forwarded-for", ip);

    const hasBody = request.method !== "GET" && request.method !== "HEAD" && request.body;
    let response: Response;
    try {
      response = await fetch(target + url.pathname.slice(1) + url.search, {
        method: request.method,
        headers,
        body: hasBody ? request.body : null,
        redirect: "manual",
        signal: request.signal,
        duplex: "half",
      } as RequestInit);
    } catch (error) {
      if (request.signal.aborted) throw error;
      throw new Error(`Could not reach the release at ${target}. Check that it is running.`, {
        cause: error,
      });
    }

    const responseHeaders = withoutHopByHop(response.headers);
    if (responseHeaders.has("content-encoding")) {
      // fetch already decoded the body, so these no longer describe it.
      responseHeaders.delete("content-encoding");
      responseHeaders.delete("content-length");
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  };
}

function parseOrigin(origin: string): string | undefined {
  if (typeof origin !== "string" || !URL.canParse(origin)) return undefined;
  const url = new URL(origin);
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    return undefined;
  }
  if (origin.includes("?") || origin.includes("#")) return undefined;
  return url.origin + "/";
}

function withoutHopByHop(source: Headers): Headers {
  const headers = new Headers(source);
  for (const name of (headers.get("connection") ?? "").split(",")) {
    if (name.trim()) headers.delete(name.trim());
  }
  for (const name of hopByHop) headers.delete(name);
  return headers;
}

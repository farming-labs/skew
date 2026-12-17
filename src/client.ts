import { pinNames, releaseId } from "./pin.js";

export interface SkewClientOptions {
  /** The ID embedded in this page by the release that rendered it. */
  releaseId: string;
  /** Must match the router's header. Defaults to `x-deployment-id`. */
  header?: string;
  /** Must match the router's query parameter. Defaults to `dpl`. */
  query?: string;
}

/** Pin selected browser requests to one release without changing global fetch. */
export function createSkewClient(options: SkewClientOptions) {
  const id = options.releaseId;
  if (typeof id !== "string" || !releaseId.test(id)) {
    throw new TypeError("Set `releaseId` to 1 to 200 letters, digits, or . _ ~ -.");
  }
  const { header, query } = pinNames(options);

  function localUrl(input: string | URL) {
    const url = new URL(input, document.baseURI);
    if (
      url.origin !== location.origin ||
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password
    ) {
      throw new TypeError("Use a same-origin HTTP(S) URL without credentials.");
    }
    return url;
  }

  return {
    /** Use for a lazy chunk or a form action. Top-level GET navigations still load current. */
    url(input: string | URL): string {
      const url = localUrl(input);
      url.searchParams.set(query, id);
      return url.href;
    },
    /** Send a same-origin request. The browser also checks the origin on redirects. */
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const request = new Request(input, { ...init, mode: "same-origin" });
      localUrl(request.url);
      request.headers.set(header, id);
      if (request.headers.get(header) !== id) {
        throw new TypeError("Set `header` to a browser-writable request header.");
      }
      return globalThis.fetch(request);
    },
  };
}

export const token = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
export const releaseId = /^[A-Za-z0-9._~-]{1,200}$/;

export function pinNames(options: { header?: string; query?: string }) {
  const { header = "x-deployment-id", query = "dpl" } = options;
  if (typeof header !== "string" || !token.test(header)) {
    throw new TypeError("Use a valid HTTP header name for `header`.");
  }
  if (typeof query !== "string" || !query.trim()) {
    throw new TypeError("Use a non-empty query parameter name for `query`.");
  }
  return { header, query };
}
